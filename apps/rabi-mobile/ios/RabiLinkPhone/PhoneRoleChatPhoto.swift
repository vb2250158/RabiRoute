import CoreTransferable
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// Photos gives us a short-lived URL. Retain exactly this selection until staged, replaced or dismissed.
final class PhoneRoleChatPhoto: Transferable {
    let url: URL
    private let folder: URL

    private init(_ source: URL) throws {
        let info = try source.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
        guard info.isRegularFile == true, info.isSymbolicLink != true,
              let type = UTType(filenameExtension: source.pathExtension), type.conforms(to: .image)
        else { throw RelayPhoneError.attachmentUnavailable }
        guard let bytes = info.fileSize, bytes > 0, bytes <= PhoneStagedAttachment.maxBytes
        else { throw RelayPhoneError.attachmentSize }
        let manager = FileManager.default
        folder = manager.temporaryDirectory.appendingPathComponent("chat-photo-" + UUID().uuidString, isDirectory: true)
        url = folder.appendingPathComponent(source.lastPathComponent)
        try manager.createDirectory(at: folder, withIntermediateDirectories: false,
                                    attributes: [.protectionKey: FileProtectionType.complete])
        do {
            try manager.copyItem(at: source, to: url)
            try manager.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: url.path)
        } catch {
            try? manager.removeItem(at: folder)
            throw error
        }
    }

    deinit { try? FileManager.default.removeItem(at: folder) }

    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(importedContentType: .image) { try PhoneRoleChatPhoto($0.file) }
    }
}

struct PhoneRolePhotoPicker: ViewModifier {
    @Binding var presented: Bool
    @Binding var preparing: Bool
    @Binding var selection: PhoneAttachmentSource?
    @Binding var errorText: String?
    @State private var item: PhotosPickerItem?

    func body(content: Content) -> some View {
        content.photosPicker(isPresented: $presented, selection: $item, matching: .images, preferredItemEncoding: .compatible)
            .task(id: item) {
                guard let selected = item else { return }
                preparing = true
                errorText = nil
                defer {
                    if item == selected { preparing = false; item = nil }
                }
                do {
                    guard let photo = try await selected.loadTransferable(type: PhoneRoleChatPhoto.self) else {
                        throw RelayPhoneError.attachmentUnavailable
                    }
                    if !Task.isCancelled, item == selected { selection = .photo(photo) }
                } catch {
                    if !Task.isCancelled, item == selected { errorText = error.localizedDescription }
                }
            }
    }
}
