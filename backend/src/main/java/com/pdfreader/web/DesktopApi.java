package com.pdfreader.web;

import jakarta.servlet.http.HttpServletRequest;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

import javax.swing.ImageIcon;
import javax.swing.JOptionPane;
import javax.swing.SwingUtilities;
import java.awt.Color;
import java.awt.GraphicsEnvironment;
import java.awt.Rectangle;
import java.awt.Robot;
import java.awt.event.InputEvent;
import java.awt.image.BufferedImage;
import java.util.Set;
import java.util.concurrent.atomic.AtomicBoolean;

@RestController
class DesktopApi {
    private static final String DIRECT = DesktopApi.class.getName() + ".direct";
    record Mode(boolean direct) {}
    record Step(String action, Integer x, Integer y) {}
    record Result(boolean executed, String message) {}
    private final AtomicBoolean pending = new AtomicBoolean();

    private static void checkOrigin(HttpServletRequest request) {
        if (!("http://" + request.getHeader("Host")).equals(request.getHeader("Origin"))
                || !"same-origin".equals(request.getHeader("Sec-Fetch-Site"))) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN);
        }
    }

    private static boolean direct(HttpServletRequest request) {
        var session = request.getSession(false);
        return session != null && Boolean.TRUE.equals(session.getAttribute(DIRECT));
    }

    @GetMapping("/api/desktop/mode")
    ResponseEntity<Mode> mode(HttpServletRequest request) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(new Mode(direct(request)));
    }

    @PostMapping(value = "/api/desktop/mode", consumes = MediaType.APPLICATION_JSON_VALUE)
    ResponseEntity<Mode> configure(HttpServletRequest request, @RequestBody Mode mode) {
        checkOrigin(request);
        var session = request.getSession(mode.direct());
        if (mode.direct()) session.setAttribute(DIRECT, true);
        else if (session != null) session.removeAttribute(DIRECT);
        return mode(request);
    }

    @PostMapping(value = "/api/desktop/step", consumes = MediaType.APPLICATION_JSON_VALUE)
    Result step(HttpServletRequest request, @RequestBody Step step) throws Exception {
        checkOrigin(request);
        if (!valid(step)) throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
        if (GraphicsEnvironment.isHeadless()) return new Result(false, "当前环境没有可交互的桌面。");
        if (!pending.compareAndSet(false, true)) return new Result(false, "请先结束上一次桌面操作。");
        try {
            boolean automatic = direct(request);
            var devices = GraphicsEnvironment.getLocalGraphicsEnvironment().getScreenDevices();
            if (devices.length != 1) return new Result(false, "为避免坐标偏移，桌面动作仅支持单显示器。");
            var bounds = devices[0].getDefaultConfiguration().getBounds();
            var robot = new Robot(devices[0]);
            int x = bounds.x + step.x * bounds.width / 1000;
            int y = bounds.y + step.y * bounds.height / 1000;
            // Give the user time to bring the target window to the foreground.
            robot.delay(3000);
            var region = bounds.intersection(new Rectangle(x - 180, y - 110, 360, 220));
            var before = robot.createScreenCapture(region);
            if (!authorized(automatic, () -> approve(step, before, x - region.x, y - region.y))) {
                return new Result(false, "已取消桌面操作。");
            }
            robot.delay(450);
            var after = robot.createScreenCapture(region);
            if (!unchanged(before, after)) return new Result(false, "目标区域发生变化，已取消操作。");
            if (automatic && !direct(request)) return new Result(false, "直接执行已关闭，已取消操作。");
            robot.mouseMove(x, y);
            if ("点击".equals(step.action)) {
                robot.mousePress(InputEvent.BUTTON1_DOWN_MASK);
                robot.mouseRelease(InputEvent.BUTTON1_DOWN_MASK);
            } else {
                robot.mouseWheel("上滚".equals(step.action) ? -3 : 3);
            }
            return new Result(true, "已执行一次" + step.action + "，请核对目标窗口。");
        } finally {
            pending.set(false);
        }
    }

    static boolean authorized(boolean automatic, java.util.concurrent.Callable<Boolean> preview) throws Exception {
        return automatic || preview.call();
    }

    static boolean valid(Step step) {
        return step.action != null && Set.of("点击", "上滚", "下滚").contains(step.action)
                && step.x != null && step.x >= 0 && step.x < 1000
                && step.y != null && step.y >= 0 && step.y < 1000;
    }

    static boolean unchanged(BufferedImage before, BufferedImage after) {
        for (int y = 0; y < before.getHeight(); y++) {
            for (int x = 0; x < before.getWidth(); x++) {
                if (before.getRGB(x, y) != after.getRGB(x, y)) return false;
            }
        }
        return true;
    }

    // In manual mode the user approves the local preview, which never leaves this process.
    private boolean approve(Step step, BufferedImage image, int x, int y) throws Exception {
        var allowed = new AtomicBoolean();
        SwingUtilities.invokeAndWait(() -> {
            var preview = new BufferedImage(image.getWidth(), image.getHeight(), BufferedImage.TYPE_INT_RGB);
            var g = preview.createGraphics();
            g.drawImage(image, 0, 0, null);
            g.setColor(Color.RED);
            g.drawOval(x - 10, y - 10, 20, 20);
            g.drawLine(x - 13, y, x + 13, y);
            g.drawLine(x, y - 13, x, y + 13);
            g.dispose();
            var choices = new String[]{"取消", "确认" + step.action};
            var pane = new JOptionPane(new Object[]{"请核对红色十字处的目标。不要确认敏感操作。", new ImageIcon(preview)},
                    JOptionPane.WARNING_MESSAGE, JOptionPane.DEFAULT_OPTION, null, choices, choices[0]);
            var dialog = pane.createDialog("知·agent · 单次桌面操作");
            dialog.setAlwaysOnTop(true);
            try {
                dialog.setVisible(true);
                allowed.set(choices[1].equals(pane.getValue()));
            } finally { dialog.dispose(); }
        });
        return allowed.get();
    }
}
