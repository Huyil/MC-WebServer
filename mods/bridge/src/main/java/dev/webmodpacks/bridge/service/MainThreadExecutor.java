package dev.webmodpacks.bridge.service;

import net.minecraft.server.MinecraftServer;

import java.util.concurrent.Callable;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;

public class MainThreadExecutor {
    private final MinecraftServer server;

    public MainThreadExecutor(MinecraftServer server) {
        this.server = server;
    }

    public <T> T callSync(Callable<T> task, long timeoutMs) throws Exception {
        if (server.isSameThread()) {
            return task.call();
        }
        CompletableFuture<T> future = new CompletableFuture<>();
        server.execute(() -> {
            try {
                future.complete(task.call());
            } catch (Throwable t) {
                future.completeExceptionally(t);
            }
        });
        try {
            return future.get(timeoutMs, TimeUnit.MILLISECONDS);
        } catch (ExecutionException e) {
            Throwable cause = e.getCause();
            if (cause instanceof Exception ex) {
                throw ex;
            }
            if (cause instanceof Error err) {
                throw err;
            }
            throw new RuntimeException(cause != null ? cause : e);
        }
    }

    public <T> T callSync(Callable<T> task) throws Exception {
        return callSync(task, 5000);
    }
}
