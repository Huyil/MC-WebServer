package dev.webmodpacks.bridge.service;

import net.minecraft.core.BlockPos;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.tags.BlockTags;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.phys.shapes.VoxelShape;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedList;
import java.util.List;
import java.util.Map;
import java.util.PriorityQueue;

/**
 * Lightweight server-side A* over walkable block positions for Web click-to-move.
 * Uses the real level block collision shapes, supports 1-block step-ups, small drops and
 * diagonal walking with corner clearance, and rejects fluids / obvious hazard blocks.
 */
public final class GroundPathfinder {
    public record Point(int x, int y, int z) {}

    private record OpenNode(long key, double g, double f) {}

    private static final int[][] CARDINAL = {{1, 0}, {-1, 0}, {0, 1}, {0, -1}};
    private static final int[][] DIAGONAL = {{1, 1}, {1, -1}, {-1, 1}, {-1, -1}};
    private static final int MAX_FALL = 3;
    private static final double STEP_UP_COST = 1.5;
    private static final double DIAGONAL_COST = 1.41421356237;

    private GroundPathfinder() {}

    /**
     * @return path including the resolved start and goal nodes, or null when unreachable / out of range.
     */
    public static List<Point> findPath(ServerLevel level, Point start, Point requestedGoal, int maxNodes, double maxDistance) {
        Point s = resolveNearbyStandable(level, start, 1, 2);
        if (s == null) return null;
        Point g = resolveNearbyStandable(level, requestedGoal, 3, 6);
        if (g == null) return null;
        if (Math.hypot(g.x - s.x, g.z - s.z) > maxDistance) return null;
        if (s.equals(g)) return List.of(s);

        long startKey = key(s.x, s.y, s.z);
        long goalKey = key(g.x, g.y, g.z);
        Map<Long, Double> gScore = new HashMap<>();
        Map<Long, Long> cameFrom = new HashMap<>();
        Map<Long, Point> points = new HashMap<>();
        PriorityQueue<OpenNode> open = new PriorityQueue<>(Comparator.comparingDouble(n -> n.f));
        gScore.put(startKey, 0.0);
        points.put(startKey, s);
        open.add(new OpenNode(startKey, 0.0, heuristic(s, g)));

        int expanded = 0;
        while (!open.isEmpty() && expanded < maxNodes) {
            OpenNode cur = open.poll();
            Double known = gScore.get(cur.key());
            if (known == null || cur.g() > known + 1e-9) continue;
            if (cur.key() == goalKey) {
                return reconstruct(cur.key(), cameFrom, points, startKey);
            }
            expanded++;
            Point p = points.get(cur.key());
            double baseG = cur.g();

            for (int[] d : CARDINAL) {
                int nx = p.x() + d[0];
                int nz = p.z() + d[1];
                if (standable(level, nx, p.y(), nz)) {
                    relax(nx, p.y(), nz, baseG + 1.0, cur.key(), g, gScore, cameFrom, points, open);
                }
                if (clearColumn(level, p.x(), p.y() + 2, p.z()) && standable(level, nx, p.y() + 1, nz)) {
                    relax(nx, p.y() + 1, nz, baseG + STEP_UP_COST, cur.key(), g, gScore, cameFrom, points, open);
                }
                for (int drop = 1; drop <= MAX_FALL; drop++) {
                    int ny = p.y() - drop;
                    if (standable(level, nx, ny, nz)) {
                        relax(nx, ny, nz, baseG + 1.0 + drop * 0.5, cur.key(), g, gScore, cameFrom, points, open);
                        break;
                    }
                    if (!clearColumn(level, nx, ny, nz)) break;
                }
            }

            for (int[] d : DIAGONAL) {
                int nx = p.x() + d[0];
                int nz = p.z() + d[1];
                if (!clearColumn(level, p.x() + d[0], p.y(), p.z())) continue;
                if (!clearColumn(level, p.x(), p.y(), p.z() + d[1])) continue;
                if (standable(level, nx, p.y(), nz)) {
                    relax(nx, p.y(), nz, baseG + DIAGONAL_COST, cur.key(), g, gScore, cameFrom, points, open);
                }
            }
        }
        return null;
    }

    private static void relax(
        int x, int y, int z,
        double tentativeG,
        long parentKey,
        Point goal,
        Map<Long, Double> gScore,
        Map<Long, Long> cameFrom,
        Map<Long, Point> points,
        PriorityQueue<OpenNode> open
    ) {
        long k = key(x, y, z);
        Double old = gScore.get(k);
        if (old != null && tentativeG >= old - 1e-9) return;
        Point np = new Point(x, y, z);
        gScore.put(k, tentativeG);
        points.put(k, np);
        cameFrom.put(k, parentKey);
        open.add(new OpenNode(k, tentativeG, tentativeG + heuristic(np, goal)));
    }

    private static List<Point> reconstruct(long goalKey, Map<Long, Long> cameFrom, Map<Long, Point> points, long startKey) {
        LinkedList<Point> out = new LinkedList<>();
        Long k = goalKey;
        int guard = 0;
        while (k != null && guard++ < 100000) {
            Point p = points.get(k);
            if (p == null) break;
            out.addFirst(p);
            if (k == startKey) break;
            k = cameFrom.get(k);
        }
        return new ArrayList<>(out);
    }

    private static double heuristic(Point a, Point b) {
        double dx = a.x() - b.x();
        double dz = a.z() - b.z();
        return Math.sqrt(dx * dx + dz * dz) + Math.abs(a.y() - b.y()) * 0.5;
    }

    private static long key(int x, int y, int z) {
        return BlockPos.asLong(x, y, z);
    }

    private static Point resolveNearbyStandable(ServerLevel level, Point origin, int horizontalRadius, int maxDrop) {
        Point best = null;
        double bestScore = Double.MAX_VALUE;
        for (int dy = -maxDrop; dy <= 2; dy++) {
            for (int dx = -horizontalRadius; dx <= horizontalRadius; dx++) {
                for (int dz = -horizontalRadius; dz <= horizontalRadius; dz++) {
                    int x = origin.x() + dx;
                    int y = origin.y() + dy;
                    int z = origin.z() + dz;
                    if (!standable(level, x, y, z)) continue;
                    double score = dx * dx + dz * dz + dy * dy * 0.6;
                    if (score < bestScore) {
                        bestScore = score;
                        best = new Point(x, y, z);
                    }
                }
            }
        }
        return best;
    }

    private static boolean standable(ServerLevel level, int x, int y, int z) {
        return passable(level, x, y, z) && passable(level, x, y + 1, z) && supported(level, x, y - 1, z);
    }

    private static boolean clearColumn(ServerLevel level, int x, int y, int z) {
        return passable(level, x, y, z) && passable(level, x, y + 1, z);
    }

    private static boolean passable(ServerLevel level, int x, int y, int z) {
        BlockPos pos = new BlockPos(x, y, z);
        BlockState st = level.getBlockState(pos);
        if (hazard(st)) return false;
        if (st.isAir()) return true;
        return st.getCollisionShape(level, pos).isEmpty();
    }

    private static boolean supported(ServerLevel level, int x, int y, int z) {
        BlockPos pos = new BlockPos(x, y, z);
        BlockState st = level.getBlockState(pos);
        if (hazard(st)) return false;
        if (st.isAir()) return false;
        VoxelShape shape = st.getCollisionShape(level, pos);
        return !shape.isEmpty() && shape.max(net.minecraft.core.Direction.Axis.Y) > 0.05;
    }

    private static boolean hazard(BlockState st) {
        if (!st.getFluidState().isEmpty()) return true;
        return st.is(BlockTags.FIRE)
            || st.is(Blocks.MAGMA_BLOCK)
            || st.is(Blocks.CACTUS)
            || st.is(Blocks.SWEET_BERRY_BUSH)
            || st.is(Blocks.POWDER_SNOW)
            || st.is(Blocks.CAMPFIRE)
            || st.is(Blocks.SOUL_CAMPFIRE)
            || st.is(Blocks.WITHER_ROSE)
            || st.is(Blocks.POINTED_DRIPSTONE);
    }
}
