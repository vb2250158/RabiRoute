import Foundation

/// Block layout for a phone bubble. Inline markup is handled by Foundation on the device.
/// A pathological document remains selectable as plain text, without truncating the reply.
enum PhoneMarkdown {
    enum Block: Equatable {
        case paragraph(String)
        case heading(Int, String)
        case item(String, String)
        case quote(String)
        case code(String)
        case divider
        case table([[String]])
        case literal(String)
    }

    static func webLink(_ url: URL) -> Bool {
        guard let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http",
              let host = url.host, !host.isEmpty, url.user == nil, url.password == nil else { return false }
        return url.port.map { (1...65535).contains($0) } ?? true
    }

    static func blocks(_ source: String) -> [Block] {
        guard source.utf8.count <= 128 * 1024 else { return [.literal(source)] }
        let lines = source.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
        var blocks: [Block] = []
        var paragraph: [String] = []
        func flush() {
            guard !paragraph.isEmpty else { return }
            blocks.append(.paragraph(paragraph.joined(separator: "\n")))
            paragraph.removeAll(keepingCapacity: true)
        }
        var i = 0
        while i < lines.count {
            guard blocks.count < 512 else { return [.literal(source)] }
            let raw = lines[i]
            let line = raw.trimmingCharacters(in: .whitespaces)
            i += 1
            if line.isEmpty { flush(); continue }
            let tick: Character = "\u{60}"
            if let first = line.first, first == tick || first == "~", line.prefix(while: { $0 == first }).count >= 3 {
                flush()
                let fence = line.prefix { $0 == first }
                let start = i
                while i < lines.count {
                    let end = lines[i].trimmingCharacters(in: .whitespaces)
                    if end.hasPrefix(fence) && end.allSatisfy({ $0 == first }) { break }
                    i += 1
                }
                blocks.append(.code(lines[start..<i].joined(separator: "\n")))
                if i < lines.count { i += 1 }
            } else if let first = line.first, "-*_".contains(first), line.count >= 3, line.allSatisfy({ $0 == first }) {
                flush()
                blocks.append(.divider)
            } else if line.hasPrefix(">") {
                flush()
                var quotes = [line.dropFirst().trimmingCharacters(in: .whitespaces)]
                while i < lines.count, lines[i].hasPrefix(">") {
                    quotes.append(lines[i].dropFirst().trimmingCharacters(in: .whitespaces))
                    i += 1
                }
                blocks.append(.quote(quotes.joined(separator: "\n")))
            } else if let cells = columns(line), i < lines.count, let divider = columns(lines[i]),
                      cells.count == divider.count, divider.allSatisfy(isTableDivider) {
                flush()
                i += 1
                var rows = [cells]
                while i < lines.count, let row = columns(lines[i]), row.count == cells.count {
                    rows.append(row)
                    i += 1
                    if rows.count > 128 { return [.literal(source)] }
                }
                blocks.append(.table(rows))
            } else if let prefix = line.firstIndex(where: \.isWhitespace),
                      let block = marker(String(line[..<prefix]), content: line[prefix...].trimmingCharacters(in: .whitespaces)) {
                flush()
                blocks.append(block)
            } else {
                paragraph.append(raw)
            }
        }
        flush()
        return blocks.isEmpty ? [.literal(source)] : blocks
    }

    private static func marker(_ token: String, content: String) -> Block? {
        if (1...6).contains(token.count), token.allSatisfy({ $0 == "#" }) {
            return .heading(token.count, content)
        }
        if ["-", "*", "+"].contains(token) {
            if content.hasPrefix("[ ] ") { return .item("☐", String(content.dropFirst(4))) }
            if content.hasPrefix("[x] ") || content.hasPrefix("[X] ") { return .item("☑", String(content.dropFirst(4))) }
            return .item("•", content)
        }
        if (2...10).contains(token.count), token.last == "." || token.last == ")",
           token.dropLast().allSatisfy(\.isNumber) {
            return .item(token, content)
        }
        return nil
    }

    private static func columns(_ line: String) -> [String]? {
        guard line.contains("|"), !line.contains("\\|"), !line.contains("\u{60}") else { return nil }
        var trimmed = line.trimmingCharacters(in: .whitespaces)[...]
        if trimmed.first == "|" { trimmed = trimmed.dropFirst() }
        if trimmed.last == "|" { trimmed = trimmed.dropLast() }
        let cells = trimmed.split(separator: "|", maxSplits: 12, omittingEmptySubsequences: false)
        guard (2...12).contains(cells.count) else { return nil }
        return cells.map { $0.trimmingCharacters(in: .whitespaces) }
    }

    private static func isTableDivider(_ cell: String) -> Bool {
        let dashes = cell.trimmingCharacters(in: CharacterSet(charactersIn: ":"))
        return dashes.count >= 3 && dashes.allSatisfy { $0 == "-" }
    }
}

#if canImport(SwiftUI) && !PHONE_AGENT_CONTRACT_TEST
import SwiftUI

/// No HTML renderer or image loader. Web links are handled only by an explicit tap.
struct PhoneAgentMarkdown: View, Equatable {
    let source: String
    let size: CGFloat

    var body: some View {
        let blocks = PhoneMarkdown.blocks(source)
        VStack(alignment: .leading, spacing: PhoneLayout.snugSpace) {
            ForEach(blocks.indices, id: \.self) { index in
                block(blocks[index])
            }
        }
        .font(.system(size: size))
        .foregroundStyle(PhoneTheme.text)
        .textSelection(.enabled)
        .environment(\.openURL, OpenURLAction { url in
            PhoneMarkdown.webLink(url) ? .systemAction : .discarded
        })
    }

    @ViewBuilder private func block(_ block: PhoneMarkdown.Block) -> some View {
        switch block {
        case .literal(let source):
            Text(verbatim: source)
        case .paragraph(let text):
            inline(text)
        case .heading(let level, let title):
            inline(title)
                .font(.system(size: size + CGFloat(max(0, 4 - level) * 2), weight: .semibold))
                .accessibilityAddTraits(.isHeader)
        case .quote(let text):
            inline(text)
                .foregroundStyle(PhoneTheme.muted)
                .padding(.leading, PhoneLayout.baseSpace)
                .overlay(alignment: .leading) { Capsule().fill(PhoneTheme.accent).frame(width: 3) }
        case .item(let marker, let text):
            HStack(alignment: .firstTextBaseline, spacing: PhoneLayout.snugSpace) {
                Text(verbatim: marker).foregroundStyle(PhoneTheme.accent)
                inline(text)
            }
        case .code(let text):
            ScrollView(.horizontal) {
                Text(verbatim: text)
                    .font(.system(size: max(PhoneLayout.labelText, size - 1), design: .monospaced))
                    .fixedSize(horizontal: true, vertical: false)
                    .padding(PhoneLayout.snugSpace)
            }
            .background(PhoneTheme.canvas, in: RoundedRectangle(cornerRadius: PhoneLayout.fieldRadius))
        case .divider:
            Divider()
        case .table(let rows):
            ScrollView(.horizontal) {
                Grid(alignment: .topLeading, horizontalSpacing: PhoneLayout.baseSpace,
                     verticalSpacing: PhoneLayout.snugSpace) {
                    ForEach(rows.indices, id: \.self) { r in
                        GridRow {
                            ForEach(rows[r].indices, id: \.self) { c in
                                inline(rows[r][c])
                                    .fontWeight(r == 0 ? .semibold : .regular)
                                    .frame(maxWidth: 260, alignment: .leading)
                            }
                        }
                        if r == 0 { Divider().gridCellUnsizedAxes(.horizontal) }
                    }
                }
                .padding(.vertical, PhoneLayout.tightSpace)
            }
        }
    }

    private func inline(_ source: String) -> Text {
        guard source.utf8.count <= 16_384 else { return Text(verbatim: source) }
        let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        guard var value = try? AttributedString(markdown: source, options: options), !value.characters.isEmpty else {
            return Text(verbatim: source)
        }
        let blocked = value.runs.compactMap { run -> Range<AttributedString.Index>? in
            guard let url = run.link, !PhoneMarkdown.webLink(url) else { return nil }
            return run.range
        }
        for range in blocked { value[range].link = nil }
        return Text(value)
    }
}
#endif
