import Foundation

extension PhoneLocalAgentStore {
    private static let limit = 128 * 1024
    private static let skillRoots = [["skills"], [".agents", "skills"], [".codex", "skills"]]
    private var folders: URL { get throws { try root().appendingPathComponent("folders.json") } }

    private func bookmarks() throws -> [String: Data] {
        let url = try folders
        guard FileManager.default.fileExists(atPath: url.path) else { return [:] }
        return try JSONDecoder().decode([String: Data].self, from: Data(contentsOf: url))
    }

    private func directory(_ id: String, _ url: URL) -> PhoneAgentObject {
        ["id": id, "name": url.lastPathComponent, "writable": FileManager.default.isWritableFile(atPath: url.path)]
    }

    func grant(_ url: URL) throws -> PhoneAgentObject {
        guard url.isFileURL, url.startAccessingSecurityScopedResource() else { throw LocalAgentProblem("无法访问目录，请重新授权。") }
        defer { url.stopAccessingSecurityScopedResource() }
        guard try url.resourceValues(forKeys: [.isDirectoryKey]).isDirectory == true else { throw PhoneModelError.fields }
        var grants = try bookmarks()
        var key = UUID().uuidString
        for (id, data) in grants {
            var stale = false
            if let other = try? URL(resolvingBookmarkData: data, options: [.withoutUI], relativeTo: nil,
                                    bookmarkDataIsStale: &stale), other.standardizedFileURL == url.standardizedFileURL {
                key = id
                break
            }
        }
        grants[key] = try url.bookmarkData(options: [.minimalBookmark], includingResourceValuesForKeys: nil, relativeTo: nil)
        try JSONEncoder().encode(grants).write(to: folders, options: [.atomic, .completeFileProtection])
        return directory(key, url)
    }

    private func inFolder<T>(_ id: String, _ operation: (URL) throws -> T) throws -> T {
        try Task.checkCancellation()
        if id.isEmpty {
            let url = try root().appendingPathComponent("workspace", isDirectory: true)
            try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
            return try operation(url)
        }
        guard let data = try bookmarks()[id] else { throw LocalAgentProblem("请重新选择工作目录。") }
        var stale = false
        let url = try URL(resolvingBookmarkData: data, options: [.withoutUI], relativeTo: nil, bookmarkDataIsStale: &stale)
        guard !stale, url.isFileURL, url.startAccessingSecurityScopedResource() else {
            throw LocalAgentProblem("目录权限已过期，请重新选择目录。")
        }
        defer { url.stopAccessingSecurityScopedResource() }
        return try operation(url)
    }

    func directories() throws -> [PhoneAgentObject] {
        try bookmarks().keys.compactMap { id in try? inFolder(id) { directory(id, $0) } }
    }

    private func validFile(_ name: String) -> Bool {
        name.range(of: #"\A[\p{L}\p{N}_ -][\p{L}\p{N}_. -]{0,90}\.(txt|md|json|csv)\z"#,
                   options: [.caseInsensitive, .regularExpression]) != nil
    }

    private func child(_ name: String, in parent: URL, folder: Bool = false) throws -> URL {
        guard !name.isEmpty, name != ".", name != "..", !name.contains("/"), !name.contains("\\"),
              name.rangeOfCharacter(from: .controlCharacters) == nil else { throw LocalAgentProblem("文件名无效。") }
        let url = parent.appendingPathComponent(name, isDirectory: folder)
        let normalized = url.resolvingSymlinksInPath().standardizedFileURL
        guard normalized.deletingLastPathComponent().path == parent.resolvingSymlinksInPath().standardizedFileURL.path,
              normalized.lastPathComponent == url.lastPathComponent,
              (try? FileManager.default.destinationOfSymbolicLink(atPath: url.path)) == nil else {
            throw LocalAgentProblem("请选择工作目录里的普通文件。")
        }
        return url
    }

    private func read(_ url: URL) throws -> String {
        let values = try url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey])
        guard values.isRegularFile == true, values.isSymbolicLink != true else { throw LocalAgentProblem("请选择普通文件。") }
        let file = try FileHandle(forReadingFrom: url)
        defer { try? file.close() }
        let data = try file.read(upToCount: Self.limit + 1) ?? Data()
        guard data.count <= Self.limit, let text = String(data: data, encoding: .utf8) else {
            throw LocalAgentProblem("请选择不超过 128 KiB 的 UTF-8 文本文件。")
        }
        return text
    }

    func files(_ id: String) throws -> [PhoneAgentObject] {
        try inFolder(id) { folder in
            let children = try FileManager.default.contentsOfDirectory(at: folder,
                includingPropertiesForKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey, .contentModificationDateKey])
            return children.compactMap { url -> PhoneAgentObject? in
                guard validFile(url.lastPathComponent),
                      let data = try? url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey, .contentModificationDateKey]),
                      data.isRegularFile == true, data.isSymbolicLink != true else { return nil }
                return ["name": url.lastPathComponent, "bytes": data.fileSize ?? 0,
                        "updated": data.contentModificationDate?.timeIntervalSince1970 ?? 0]
            }.sorted { ($0["updated"] as? Double ?? 0) > ($1["updated"] as? Double ?? 0) }
        }
    }

    func document(_ id: String, name: String, write: String? = nil, replace: Bool = false) throws -> String {
        guard validFile(name) else { throw LocalAgentProblem("请选择工作目录下的 txt、md、json 或 csv 文件。") }
        return try inFolder(id) { folder in
            let url = try child(name, in: folder)
            guard let write else { return try read(url) }
            guard write.utf8.count <= Self.limit else { throw LocalAgentProblem("写入内容超过 128 KiB。") }
            let data = Data(write.utf8)
            try data.write(to: url, options: replace ? [.atomic] : [.withoutOverwriting])
            return name
        }
    }

    private func skillFiles(_ root: URL) throws -> [String: URL] {
        var entries: [String: URL] = [:]
        func include(_ id: String, _ directory: URL) {
            guard let url = try? child("SKILL.md", in: directory),
                  (try? url.resourceValues(forKeys: [.isRegularFileKey]))?.isRegularFile == true else { return }
            entries[id] = url
        }
        include("SKILL.md", root)
        for path in Self.skillRoots {
            var current = root
            do {
                for segment in path { current = try child(segment, in: current, folder: true) }
                guard FileManager.default.fileExists(atPath: current.path) else { continue }
                for name in try FileManager.default.contentsOfDirectory(atPath: current.path) {
                    guard let folder = try? child(name, in: current, folder: true) else { continue }
                    include((path + [name, "SKILL.md"]).joined(separator: "/"), folder)
                }
            } catch { continue }
        }
        return entries
    }

    func skills(_ id: String) throws -> [PhoneAgentObject] {
        try inFolder(id) { folder in
            try skillFiles(folder).keys.sorted().map { key in
                ["id": key, "name": key == "SKILL.md" ? key : String(key.split(separator: "/").dropLast().last ?? "SKILL.md")]
            }
        }
    }

    func validate(workspace: String, skills: [String]) throws {
        try inFolder(workspace) { folder in
            guard !skills.isEmpty else { return }
            let available = try skillFiles(folder)
            guard skills.allSatisfy({ available[$0] != nil }) else { throw LocalAgentProblem("请重新选择工作目录中的 Skill。") }
        }
    }

    func skillPrompt(_ task: LocalAgentTask) throws -> String {
        guard !task.skills.isEmpty else { return "" }
        return try inFolder(task.workspace) { folder in
            let available = try skillFiles(folder)
            var text = ""
            for id in task.skills {
                guard let url = available[id] else { throw LocalAgentProblem("找不到所选 Skill，请检查工作目录。") }
                text += "\n用户选择的 Skill 指令\n" + (try read(url))
                guard text.utf8.count <= Self.limit else { throw LocalAgentProblem("所选 Skill 内容过长，请减少数量。") }
            }
            return text
        }
    }

    func saveSkill(_ id: String, name: String, text: String, source: URL? = nil) throws -> PhoneAgentObject {
        let content: String
        if let source {
            let access = source.startAccessingSecurityScopedResource()
            defer { if access { source.stopAccessingSecurityScopedResource() } }
            content = try read(source)
        } else { content = text }
        guard !content.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, content.utf8.count <= Self.limit,
              !name.isEmpty, name == name.trimmingCharacters(in: .whitespacesAndNewlines), !name.hasPrefix("."),
              name.utf8.count <= 240 else { throw LocalAgentProblem("请检查 Skill 名称和指令，文件最长 128 KiB。") }
        return try inFolder(id) { root in
            let directory = try child("skills", in: root, folder: true)
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            let folder = try child(name, in: directory, folder: true)
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            let file = try child("SKILL.md", in: folder)
            guard !FileManager.default.fileExists(atPath: file.path) else { throw LocalAgentProblem("同名 Skill 已存在，请换一个名称。") }
            try Data(content.utf8).write(to: file, options: [.withoutOverwriting])
            return ["id": "skills/" + name + "/SKILL.md", "name": name]
        }
    }
}
