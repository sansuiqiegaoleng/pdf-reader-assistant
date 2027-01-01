package com.pdfreader.web;

import jakarta.servlet.http.HttpServletRequest;
import org.springframework.core.io.FileSystemResource;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RequestPart;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.server.ResponseStatusException;

import java.io.IOException;
import java.util.List;

@RestController
@RequestMapping("/api/library")
class LibraryApi {
    private final LibraryStore library;

    LibraryApi(LibraryStore library) {
        this.library = library;
    }

    @GetMapping
    ResponseEntity<List<LibraryStore.DocumentSummary>> list() throws IOException {
        return localResponse(library.list());
    }

    @GetMapping("/folders")
    ResponseEntity<LibraryStore.Folders> folders() throws IOException {
        return localResponse(library.folders());
    }

    @PostMapping(value = "/folders", consumes = MediaType.APPLICATION_JSON_VALUE)
    ResponseEntity<LibraryStore.Folders> organize(HttpServletRequest request,
            @RequestBody LibraryStore.FolderChange change) throws IOException {
        checkOrigin(request);
        return localResponse(library.organize(change));
    }

    @PostMapping(consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    ResponseEntity<LibraryStore.DocumentState> upload(HttpServletRequest request,
            @RequestPart MultipartFile file,
            @RequestParam(required = false) String folderId,
            @RequestPart(required = false) List<LibraryStore.Annotation> annotations) throws IOException {
        checkOrigin(request);
        return localResponse(library.register(file.getOriginalFilename(), file.getInputStream(), annotations, folderId));
    }

    @GetMapping("/{id}")
    ResponseEntity<LibraryStore.DocumentState> document(@PathVariable String id) throws IOException {
        return localResponse(library.get(id));
    }

    @GetMapping("/chats")
    ResponseEntity<List<LibraryStore.ChatEntry>> conversations() throws IOException {
        return localResponse(library.conversations());
    }

    @GetMapping("/{id}/chat")
    ResponseEntity<Chat.View> chat(@PathVariable String id) throws IOException {
        return localResponse(library.chat(id).view());
    }

    @PostMapping(value = "/{id}/chat", consumes = MediaType.APPLICATION_JSON_VALUE)
    ResponseEntity<Chat.View> updateChat(HttpServletRequest request, @PathVariable String id,
            @RequestBody Chat.Change change) throws IOException {
        checkOrigin(request);
        return localResponse(library.updateChat(id, change));
    }

    @GetMapping("/{id}/source")
    ResponseEntity<FileSystemResource> source(@PathVariable String id) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore())
                .contentType(MediaType.APPLICATION_OCTET_STREAM)
                .body(new FileSystemResource(library.source(id)));
    }

    @PostMapping(value = "/{id}/annotations", consumes = MediaType.APPLICATION_JSON_VALUE)
    ResponseEntity<LibraryStore.MutationResult> change(HttpServletRequest request, @PathVariable String id,
            @RequestBody LibraryStore.Mutation change) throws IOException {
        checkOrigin(request);
        return localResponse(library.change(id, change));
    }

    @PutMapping(value = "/{id}/copy", consumes = MediaType.APPLICATION_PDF_VALUE)
    ResponseEntity<LibraryStore.DocumentState> updateCopy(HttpServletRequest request, @PathVariable String id,
            @RequestParam long revision) throws IOException {
        checkOrigin(request);
        return localResponse(library.publish(id, revision, request.getInputStream()));
    }

    private static void checkOrigin(HttpServletRequest request) {
        if (!("http://" + request.getHeader("Host")).equals(request.getHeader("Origin"))) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN);
        }
    }

    private static <T> ResponseEntity<T> localResponse(T value) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(value);
    }
}
