package com.pdfreader.web;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.ObjectMapper;

import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.DigestInputStream;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.ArrayDeque;
import java.util.Comparator;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;

import static java.nio.file.LinkOption.NOFOLLOW_LINKS;
import static java.nio.file.StandardCopyOption.ATOMIC_MOVE;
import static java.nio.file.StandardCopyOption.REPLACE_EXISTING;

@Component
class LibraryStore {
    private static final long MAX_DOCUMENT_BYTES = 256L * 1024 * 1024;
    private static final Set<String> FORMATS = Set.of("pdf", "md", "markdown", "txt", "doc", "docx",
            "png", "jpg", "jpeg", "webp", "gif", "bmp", "avif", "ico");
    private final Path root;
    private final Path data;
    private final ObjectMapper json;

    LibraryStore(@Value("${reader.library-dir}") String directory, ObjectMapper json) {
        root = Path.of(directory).toAbsolutePath().normalize();
        data = root.resolve(".reader");
        this.json = json;
    }

    synchronized List<DocumentSummary> list() throws IOException {
        if (!Files.isDirectory(data, NOFOLLOW_LINKS)) return List.of();
        var entries = new ArrayList<DocumentSummary>();
        try (var children = Files.newDirectoryStream(data)) {
            for (var child : children) {
                var manifest = child.resolve("document.json");
                if (validDocumentId(child.getFileName().toString()) && Files.isDirectory(child, NOFOLLOW_LINKS)
                        && Files.isRegularFile(manifest, NOFOLLOW_LINKS)) {
                    var doc = readManifest(manifest);
                    entries.add(new DocumentSummary(doc.id(), doc.name(), doc.copyName()));
                }
            }
        }
        entries.sort(Comparator.comparing(DocumentSummary::copyName, String.CASE_INSENSITIVE_ORDER));
        return entries;
    }

    record Folders(Map<String, String> names, Map<String, String> assignments) {}
    record FolderChange(String action, String folderId, String name, List<String> documentIds) {}

    synchronized Folders folders() throws IOException {
        var path = data.resolve("folders.json");
        if (Files.notExists(path, NOFOLLOW_LINKS)) return new Folders(Map.of(), Map.of());
        if (!Files.isRegularFile(path, NOFOLLOW_LINKS)) throw new IOException("Invalid folder index");
        return json.readValue(path.toFile(), Folders.class);
    }

    synchronized Folders organize(FolderChange change) throws IOException {
        var current = folders();
        var names = new LinkedHashMap<>(current.names());
        var assignments = new LinkedHashMap<>(current.assignments());
        var id = change.folderId();
        var invalid = new ResponseStatusException(HttpStatus.BAD_REQUEST);
        if (change.action() == null) throw invalid;
        if (id != null && !names.containsKey(id)) throw missing();
        switch (change.action()) {
            case "create", "rename" -> {
                if ("create".equals(change.action()) != (id == null)) throw invalid;
                var name = change.name() == null ? "" : change.name().strip();
                if (name.isBlank() || name.length() > 64 || name.equals("默认文件夹")) {
                    throw invalid;
                }
                for (var entry : names.entrySet()) {
                    if (!entry.getKey().equals(id) && name.equalsIgnoreCase(entry.getValue())) {
                        throw new ResponseStatusException(HttpStatus.CONFLICT);
                    }
                }
                names.put(id == null ? UUID.randomUUID().toString() : id, name);
            }
            case "delete" -> {
                if (id == null) throw invalid;
                names.remove(id);
                assignments.values().removeIf(id::equals);
            }
            case "move", "remove" -> {
                if ("remove".equals(change.action()) && id != null) throw invalid;
                if (change.documentIds() == null || change.documentIds().isEmpty()) throw invalid;
                for (var document : change.documentIds()) {
                    if (!Files.isRegularFile(documentPath(document).resolve("document.json"), NOFOLLOW_LINKS)) {
                        throw missing();
                    }
                    if (id == null) assignments.remove(document);
                    else assignments.put(document, id);
                }
            }
            default -> throw invalid;
        }
        var updated = new Folders(names, assignments);
        Files.createDirectories(data);
        if ("remove".equals(change.action())) {
            trashDocuments(change.documentIds(), updated);
            return updated;
        }
        saveJson(data.resolve("folders.json"), updated);
        return updated;
    }

    private void trashDocuments(List<String> ids, Folders updated) throws IOException {
        var trash = data.resolve("trash");
        if (Files.notExists(trash, NOFOLLOW_LINKS)) Files.createDirectory(trash);
        if (!Files.isDirectory(trash, NOFOLLOW_LINKS)) throw new IOException("Invalid trash directory");
        var batch = Files.createTempDirectory(trash, "deleted-");
        record Move(Path from, Path to) {}
        var moves = new ArrayDeque<Move>();
        for (var id : Set.copyOf(ids)) {
            var copy = copyPath(get(id));
            if (Files.exists(copy, NOFOLLOW_LINKS)) {
                if (!Files.isRegularFile(copy, NOFOLLOW_LINKS)) throw new IOException("Invalid library copy");
                moves.add(new Move(copy, batch.resolve(copy.getFileName())));
            }
            moves.add(new Move(documentPath(id), batch.resolve(id)));
        }
        var completed = new ArrayDeque<Move>();
        try {
            for (var move : moves) {
                Files.move(move.from(), move.to());
                completed.push(move);
            }
            saveJson(data.resolve("folders.json"), updated);
        } catch (IOException failure) {
            for (var move : completed) {
                try {
                    Files.move(move.to(), move.from());
                } catch (IOException rollback) {
                    failure.addSuppressed(rollback);
                }
            }
            throw failure;
        }
    }

    DocumentState register(String originalName, InputStream input, List<Annotation> legacy, String folderId) throws IOException {
        var digest = sha256();
        var format = extension(originalName);
        if (!FORMATS.contains(format)) throw new ResponseStatusException(HttpStatus.UNSUPPORTED_MEDIA_TYPE);
        // Keep existing PDF IDs. Identical bytes can have different interpretations as TXT and Markdown.
        if (!format.equals("pdf")) digest.update((format + "\0").getBytes(StandardCharsets.US_ASCII));
        var staged = stage(new DigestInputStream(input, digest), format);
        var id = HexFormat.of().formatHex(digest.digest());
        try {
            synchronized (this) {
                var folder = data.resolve(id);
                var manifest = folder.resolve("document.json");
                var source = folder.resolve("source");
                boolean isNew = !Files.isRegularFile(manifest, NOFOLLOW_LINKS);
                if (isNew) {
                    if (folderId != null && !folders().names().containsKey(folderId)) throw missing();
                    Files.createDirectories(folder);
                    Files.move(staged, source, ATOMIC_MOVE, REPLACE_EXISTING);
                    var name = safeName(originalName);
                    var notes = legacy == null ? List.<Annotation>of() : legacy.stream()
                            .filter(Objects::nonNull).filter(Annotation::valid).toList();
                    save(new DocumentState(id, name, availableName(name, id), 0, -1, notes));
                }
                var doc = readManifest(manifest);
                if (!Files.exists(copyPath(doc), NOFOLLOW_LINKS)) {
                    var originalCopy = stage(Files.newInputStream(source), format);
                    try {
                        Files.move(originalCopy, copyPath(doc), ATOMIC_MOVE, REPLACE_EXISTING);
                        doc = doc.withPdfRevision(doc.annotations().isEmpty() ? doc.revision() : -1);
                        save(doc);
                    } finally {
                        Files.deleteIfExists(originalCopy);
                    }
                }
                // Reimporting an existing document must preserve its current folder.
                if (isNew && folderId != null) {
                    organize(new FolderChange("move", folderId, null, List.of(id)));
                }
                return doc;
            }
        } finally {
            Files.deleteIfExists(staged);
        }
    }

    synchronized DocumentState get(String id) throws IOException {
        var doc = readManifest(documentPath(id).resolve("document.json"));
        return Files.isRegularFile(copyPath(doc), NOFOLLOW_LINKS) ? doc : doc.withPdfRevision(-1);
    }

    record ChatEntry(DocumentSummary document, long revision, String id, String title, int count,
                     boolean archived, long updated) {}

    synchronized List<ChatEntry> conversations() throws IOException {
        var entries = new ArrayList<ChatEntry>();
        for (var doc : list()) {
            var path = documentPath(doc.id()).resolve("chat.json");
            if (!Files.isRegularFile(path, NOFOLLOW_LINKS)) continue;
            var chat = chat(doc.id());
            var updated = Files.getLastModifiedTime(path).toMillis();
            var active = chat.active();
            if (!active.turns().isEmpty()) {
                entries.add(new ChatEntry(doc, chat.revision(), active.id(), active.turns().getFirst().question(),
                        active.turns().size(), false, updated));
            }
            for (var saved : chat.archives()) {
                entries.add(new ChatEntry(doc, chat.revision(), saved.id(), saved.turns().getFirst().question(),
                        saved.turns().size(), true, updated));
            }
        }
        entries.sort(Comparator.comparingLong(ChatEntry::updated).reversed());
        return entries;
    }

    synchronized Chat chat(String id) throws IOException {
        var path = documentPath(id).resolve("chat.json");
        if (Files.notExists(path, NOFOLLOW_LINKS)) return Chat.empty();
        if (!Files.isRegularFile(path, NOFOLLOW_LINKS)) throw new IOException("Invalid chat file");
        return json.readValue(path.toFile(), Chat.class);
    }

    synchronized Chat.View updateChat(String id, Chat.Change change) throws IOException {
        var updated = chat(id).apply(change);
        saveJson(documentPath(id).resolve("chat.json"), updated);
        return updated.view();
    }

    synchronized Path source(String id) {
        var path = documentPath(id).resolve("source");
        if (!Files.isRegularFile(path, NOFOLLOW_LINKS)) throw missing();
        return path;
    }

    synchronized MutationResult change(String documentId, Mutation change) throws IOException {
        var doc = get(documentId);
        if (change == null || !Annotation.validId(change.id()) || (change.after() != null
                && (!change.after().valid() || !change.id().equals(change.after().id())))) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
        }
        var before = doc.annotations().stream().filter(note -> note.id().equals(change.id())).findFirst().orElse(null);
        if (Objects.equals(before, change.after())) return new MutationResult(doc, before, true);
        if (Boolean.TRUE.equals(change.checkRevision())
                && !Objects.equals(change.expectedRevision(), before == null ? null : before.version())) {
            return new MutationResult(doc, before, false);
        }
        var notes = new ArrayList<>(doc.annotations());
        notes.removeIf(note -> note.id().equals(change.id()));
        if (change.after() != null) notes.add(change.after());
        var updated = new DocumentState(doc.id(), doc.name(), doc.copyName(), doc.revision() + 1, doc.pdfRevision(), notes);
        save(updated);
        return new MutationResult(updated, before, true);
    }

    DocumentState publish(String id, long revision, InputStream input) throws IOException {
        var staged = stage(input, "pdf");
        try {
            synchronized (this) {
                var doc = get(id);
                if (!doc.copyName().endsWith(".pdf")) throw new ResponseStatusException(HttpStatus.UNSUPPORTED_MEDIA_TYPE);
                if (doc.revision() != revision) throw new ResponseStatusException(HttpStatus.CONFLICT);
                Files.move(staged, copyPath(doc), ATOMIC_MOVE, REPLACE_EXISTING);
                var updated = doc.withPdfRevision(revision);
                save(updated);
                return updated;
            }
        } finally {
            Files.deleteIfExists(staged);
        }
    }

    private Path stage(InputStream input, String format) throws IOException {
        Files.createDirectories(data);
        var path = Files.createTempFile(data, ".source-", ".part");
        try (input; var output = Files.newOutputStream(path)) {
            var header = input.readNBytes(1024);
            if (header.length == 0 || (format.equals("pdf") && !new String(header, StandardCharsets.ISO_8859_1).contains("%PDF-"))) {
                throw new ResponseStatusException(HttpStatus.UNSUPPORTED_MEDIA_TYPE);
            }
            output.write(header);
            long size = header.length;
            var buffer = new byte[65536];
            for (int count; (count = input.read(buffer)) != -1;) {
                size += count;
                if (size > MAX_DOCUMENT_BYTES) throw new ResponseStatusException(HttpStatus.PAYLOAD_TOO_LARGE);
                output.write(buffer, 0, count);
            }
            return path;
        } catch (IOException | RuntimeException failure) {
            Files.deleteIfExists(path);
            throw failure;
        }
    }

    private Path documentPath(String id) {
        if (!validDocumentId(id)) throw missing();
        var directory = data.resolve(id);
        if (!Files.isDirectory(directory, NOFOLLOW_LINKS)) throw missing();
        return directory;
    }

    private Path copyPath(DocumentState doc) throws IOException {
        var path = root.resolve(doc.copyName()).normalize();
        if (!root.equals(path.getParent()) || !FORMATS.contains(extension(doc.copyName()))) {
            throw new IOException("Invalid library file name");
        }
        return path;
    }

    private DocumentState readManifest(Path path) throws IOException {
        if (!Files.isRegularFile(path, NOFOLLOW_LINKS)) throw missing();
        try (var input = Files.newInputStream(path)) {
            return json.readValue(input, DocumentState.class);
        }
    }

    private void save(DocumentState doc) throws IOException {
        saveJson(data.resolve(doc.id()).resolve("document.json"), doc);
    }

    private void saveJson(Path path, Object value) throws IOException {
        var staged = Files.createTempFile(path.getParent(), ".metadata-", ".part");
        try {
            try (var output = Files.newOutputStream(staged)) {
                json.writeValue(output, value);
            }
            Files.move(staged, path, ATOMIC_MOVE, REPLACE_EXISTING);
        } finally {
            Files.deleteIfExists(staged);
        }
    }

    private String availableName(String name, String id) throws IOException {
        var reserved = list().stream().map(DocumentSummary::copyName).toList();
        String candidate = name;
        String base = name.substring(0, name.lastIndexOf('.'));
        String ending = name.substring(base.length());
        for (int suffix = 1; reserved.contains(candidate) || Files.exists(root.resolve(candidate), NOFOLLOW_LINKS); suffix++) {
            candidate = base + " (" + id.substring(0, 8) + (suffix == 1 ? "" : "-" + suffix) + ")" + ending;
        }
        return candidate;
    }

    private static String extension(String name) {
        if (name == null || !name.contains(".")) return "";
        return name.substring(name.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT);
    }

    private static String safeName(String name) {
        String base = name.substring(0, name.lastIndexOf('.'))
                .replaceAll("[\\p{Cntrl}/\\\\:*?\"<>|]", "_").strip().replaceAll("^[. ]+|[. ]+$", "");
        var shortName = new StringBuilder();
        base.codePoints().limit(65).forEach(shortName::appendCodePoint);
        return (shortName.isEmpty() ? "文档" : shortName.toString()) + "." + extension(name);
    }

    private static ResponseStatusException missing() {
        return new ResponseStatusException(HttpStatus.NOT_FOUND);
    }

    private static MessageDigest sha256() {
        try {
            return MessageDigest.getInstance("SHA-256");
        } catch (NoSuchAlgorithmException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    private static boolean validDocumentId(String value) {
        return value != null && value.matches("[0-9a-f]{64}");
    }

    record InkPoint(Double x, Double y, Double pressure) {
        boolean valid(double originX, double originY) {
            return x != null && y != null && pressure != null
                    && Annotation.normalized(x) && Annotation.normalized(y) && Annotation.normalized(pressure)
                    && originX + x <= 1.000001 && originY + y <= 1.000001;
        }
    }

    record Annotation(String id, String kind, int page, double x, double y, Double width, Double height,
                      Double boxWidth, String shape, String content, long updated, String revision, String color, Integer fontSize,
                      Integer inkWidth, List<InkPoint> inkPoints) {
        static boolean validId(String id) {
            return id != null && id.matches("[a-fA-F0-9-]{36}");
        }

        boolean valid() {
            return validId(id) && kind != null && List.of("highlight", "note", "text", "ink").contains(kind)
                    && page > 0 && normalized(x) && normalized(y)
                    && (!kind.equals("highlight") || (width != null && height != null
                    && width > 0 && height > 0 && normalized(width) && normalized(height)))
                    && (boxWidth == null || normalized(boxWidth)) && content != null && content.length() <= 4000
                    && updated >= 0 && (revision == null || validId(revision))
                    && (color == null || color.matches("#[0-9a-fA-F]{6}"))
                    && (shape == null || (kind.equals("note") && List.of("plain", "rectangle", "rounded", "bar").contains(shape)))
                    && (fontSize == null || ((kind.equals("text") || kind.equals("note"))
                    && List.of(10, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48).contains(fontSize)))
                    && validInk();
        }

        private boolean validInk() {
            if (!kind.equals("ink")) return inkWidth == null && inkPoints == null;
            return inkWidth != null && List.of(1, 2, 4, 6, 8).contains(inkWidth)
                    && inkPoints != null && !inkPoints.isEmpty() && inkPoints.size() <= 8192
                    && inkPoints.stream().allMatch(point -> point != null && point.valid(x, y));
        }

        private static boolean normalized(double value) {
            return value >= 0 && value <= 1;
        }

        String version() {
            return revision == null ? Long.toString(updated) : revision;
        }
    }

    record Mutation(String id, Annotation after, Boolean checkRevision, String expectedRevision) {}
    record MutationResult(DocumentState document, Annotation before, boolean applied) {}
    record DocumentSummary(String id, String name, String copyName) {}
    record DocumentState(String id, String name, String copyName, long revision, long pdfRevision, List<Annotation> annotations) {
        DocumentState withPdfRevision(long value) {
            return new DocumentState(id, name, copyName, revision, value, annotations);
        }
    }
}
