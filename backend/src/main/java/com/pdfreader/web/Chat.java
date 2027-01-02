package com.pdfreader.web;

import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

record Chat(long revision, Conversation active, List<Conversation> archives) {
    record Destination(String id, int page) {}
    record Turn(String question, String answer, Integer page, String image, boolean incomplete, List<String> sources,
                List<Destination> destinations, List<String> skills) {}
    record Conversation(String id, String scope, List<Turn> turns) {
        static Conversation fresh() {
            return new Conversation(UUID.randomUUID().toString(), "folder", List.of());
        }
    }
    record Summary(String id, String title, int count) {}
    record View(long revision, Conversation active, List<Summary> archives) {}
    record Change(long revision, String action, String target, Turn turn) {}

    static Chat empty() {
        return new Chat(0, Conversation.fresh(), List.of());
    }

    View view() {
        return new View(revision, active, archives.stream().map(chat ->
                new Summary(chat.id, chat.turns.getFirst().question, chat.turns.size())).toList());
    }

    Chat apply(Change change) {
        if (change.revision != revision) throw new ResponseStatusException(HttpStatus.CONFLICT);
        var invalid = new ResponseStatusException(HttpStatus.BAD_REQUEST);
        var saved = new ArrayList<>(archives);
        var next = active;
        var target = change.target;
        switch (String.valueOf(change.action)) {
            case "append" -> {
                var turn = change.turn;
                if (turn == null || turn.question == null || turn.question.isBlank() || turn.question.length() > 6000
                        || turn.answer == null || turn.answer.isBlank() || turn.answer.length() > 50000
                        || (turn.skills != null && (turn.skills.size() > 6 || turn.skills.stream()
                        .anyMatch(name -> name == null || !name.matches("阅读|精读|核证|翻页|来源|拟批注|批注|搜索|打开|浏览器|电脑"))))
                        || turn.sources == null || turn.sources.size() > 30
                        || turn.sources.stream().anyMatch(s -> s == null || s.length() > 1024)
                        || (turn.destinations != null && (turn.destinations.size() != turn.sources.size()
                        || turn.destinations.stream().anyMatch(d -> d == null || d.page < 1 || d.id == null
                        || !d.id.matches("[a-f0-9]{64}"))))
                        || (turn.page == null) != (turn.image == null)
                        || (turn.image != null && (turn.page < 1 || turn.image.length() > 10485760
                        || !turn.image.startsWith("data:image/jpeg;base64,")))) throw invalid;
                var turns = new ArrayList<>(active.turns);
                turns.add(turn);
                next = new Conversation(active.id, active.scope, turns);
            }
            case "scope" -> {
                if (target == null || !target.matches("folder|file|all|off|dir:(none|[0-9a-f-]{36})")) throw invalid;
                next = new Conversation(active.id, target, active.turns);
            }
            case "archive", "clear" -> {
                if ("archive".equals(change.action) && !active.turns.isEmpty()) saved.addFirst(active);
                next = Conversation.fresh();
            }
            case "restore", "delete" -> {
                var found = saved.stream().filter(c -> c.id.equals(target)).findFirst().orElseThrow(() -> invalid);
                saved.remove(found);
                if ("restore".equals(change.action)) {
                    if (!active.turns.isEmpty()) saved.addFirst(active);
                    next = found;
                }
            }
            default -> throw invalid;
        }
        return new Chat(revision + 1, next, saved);
    }
}
