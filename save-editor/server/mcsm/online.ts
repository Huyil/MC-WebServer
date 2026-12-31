/**
 * 玩家在线状态检查：**写 playerdata 前必须过这一关**。
 *
 * 为什么必要：
 *  玩家在线时，服务器内存里有一份权威数据；任何一次自动存档（默认每 5 分钟）
 *  或玩家下线都会把内存版本写回磁盘，**静默覆盖**我们改好的文件。
 *  实测确认：玩家**不在线**时改文件是安全的（save-all flush 后修改仍在）。
 *
 * 实现：往实例 stdin 发 `list`，再从控制台输出里解析
 * `There are N of a max of M players online: a, b`。
 * MCSM 的命令和日志是两个接口，所以要发完等一下再读。
 */

export interface OnlinePlayers {
  /** 是否成功判断（false = 拿不到，调用方应保守处理） */
  known: boolean;
  /** 在线玩家名（小写，便于比较） */
  names: string[];
  /** 原始输出片段（给用户看） */
  raw: string;
  error?: string;
}

// 注意：日志行形如 `[13:11:43] [Server thread/INFO] [minecraft/MinecraftServer]: There are 0 of a max of ...`
// 玩家名必须**只取同一行冒号之后的内容**，不能跨行吃掉后面的日志行。
const LIST_PATTERN = /There are (\d+) of a max(?: of)? \d+ players online:[ \t]*([^\n\r]*)/i;

/** 从控制台文本里解析在线玩家列表。 */
export function parseOnlinePlayers(text: string): { count: number; names: string[] } | null {
  const m = LIST_PATTERN.exec(text);
  if (!m) return null;
  const count = Number(m[1]);
  const rest = (m[2] ?? '').trim();
  const names = rest
    ? rest
        .split(/[,，]/)
        .map((s) => s.trim())
        // 过滤掉混进来的日志片段（含 [ 或 ] 的一律不是玩家名）
        .filter((s) => s && !/[\[\]]/.test(s) && s.length <= 32)
    : [];
  // 玩家名数量应该和 count 对得上；对不上说明这一行被别的日志污染了，判为不可用
  if (names.length !== count) return null;
  return { count, names };
}

/** 简易接口，避免把 McsmClient 类型硬编码进来。 */
interface CommandableClient {
  command(cmd: string): Promise<boolean>;
  outputlog(size?: number): Promise<string>;
}

/**
 * 查询实例当前在线玩家。
 *
 * @param waitMs 发完命令等多久再读日志（面板链路有延迟，400~900ms 比较稳）
 */
export async function listOnlinePlayers(client: CommandableClient, waitMs = 900): Promise<OnlinePlayers> {
  try {
    await client.command('list');
  } catch (err) {
    return { known: false, names: [], raw: '', error: `发不出 list 命令：${(err as Error).message}` };
  }
  await new Promise((r) => setTimeout(r, waitMs));
  let text = '';
  try {
    text = await client.outputlog(200);
  } catch (err) {
    return { known: false, names: [], raw: '', error: `读不到控制台：${(err as Error).message}` };
  }
  // 只看最后一段，避免读到很早以前的 list 结果
  const tail = text.slice(-4000);
  const parsed = parseOnlinePlayers(tail);
  if (!parsed) {
    return { known: false, names: [], raw: tail.slice(-300), error: '控制台里没有找到 list 的输出' };
  }
  return { known: true, names: parsed.names.map((n) => n.toLowerCase()), raw: tail.slice(-300) };
}

/** 玩家名是否在在线列表里（忽略大小写；也支持按 UUID 判断时传空）。 */
export function isPlayerOnline(online: OnlinePlayers, name: string | null): boolean | null {
  if (!online.known) return null;
  if (!name) return null;
  return online.names.includes(name.toLowerCase());
}
