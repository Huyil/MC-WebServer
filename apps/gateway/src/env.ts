import fs from 'node:fs';
import path from 'node:path';

export interface PresetServerEnvEntry {
  id: string;
  name: string;
  address: string;
  packId?: string;
  token?: string;
  description?: string;
}

export interface GatewayConfig {
  rootDir: string;
  dataDir: string;
  packId: string;
  gatewayHost: string;
  gatewayPort: number;
  adminHost: string;
  adminPort: number;
  bridgeMode: 'auto' | 'live' | 'mock';
  bridgeWsUrl: string;
  bridgeToken: string;
  allowPrivateServers: boolean;
  cookieSecure: boolean;
  presetServers: PresetServerEnvEntry[];
  playerName: string;
  playerUuid: string;
  assets: {
    sourceDir: string;
    iconExportsDir: string;
    iconFluxDir: string;
  };
  mcsm: {
    baseUrl: string;
    apiKey: string;
    instanceUuid: string;
    daemonId: string;
    daemonUrl: string;
  };
}

function loadDotEnv(envPath: string): void {
  if (!fs.existsSync(envPath)) return;
  const raw = fs.readFileSync(envPath, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

function parseDefaultAddressFromWsUrl(wsUrl: string): string {
  try {
    const u = new URL(wsUrl);
    const port = u.port || (u.protocol === 'wss:' ? '443' : '25565');
    return `${u.hostname}:${port}`;
  } catch {
    return '127.0.0.1:25565';
  }
}

function parsePresetServers(raw: string | undefined, defaultWsUrl: string, defaultPackId: string, defaultToken: string): PresetServerEnvEntry[] {
  const remoteMappedPreset: PresetServerEnvEntry = {
    id: 'mc-huyil-7017',
    name: 'Web Modpacks 主服（mc.huyil.cn:7017）',
    address: 'mc.huyil.cn:7017',
    packId: defaultPackId,
    description: '本地服远程映射端口 (192.168.50.40)',
  };

  if (raw && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        const list = parsed
          .filter((x) => x && typeof x.address === 'string' && x.address.trim())
          .map((x, idx) => ({
            id: typeof x.id === 'string' && x.id.trim() ? x.id.trim() : `preset-${idx + 1}`,
            name: typeof x.name === 'string' && x.name.trim() ? x.name.trim() : x.address.trim(),
            address: x.address.trim(),
            ...(typeof x.packId === 'string' && x.packId.trim() ? { packId: x.packId.trim() } : {}),
            ...(typeof x.token === 'string' && x.token.trim() ? { token: x.token.trim() } : {}),
            ...(typeof x.description === 'string' && x.description.trim() ? { description: x.description.trim() } : {}),
          }));
        if (!list.some((x) => x.address.includes('mc.huyil.cn:7017'))) {
          list.push(remoteMappedPreset);
        }
        return list;
      }
    } catch {
      console.warn('[gateway] Invalid PRESET_SERVERS JSON, falling back to BRIDGE_WS_URL');
    }
  }

  const defaultAddr = parseDefaultAddressFromWsUrl(defaultWsUrl);
  const presets: PresetServerEnvEntry[] = [
    {
      id: 'default',
      name: `默认服务器（${defaultAddr}）`,
      address: defaultAddr,
      packId: defaultPackId,
      ...(defaultToken ? { token: defaultToken } : {}),
      description: defaultAddr.startsWith('192.168.') ? '局域网主服直连' : '默认预设主服',
    },
  ];
  if (!defaultAddr.includes('mc.huyil.cn:7017')) {
    presets.push(remoteMappedPreset);
  }
  return presets;
}

export function loadConfig(): GatewayConfig {
  const rootDir = path.resolve(import.meta.dirname, '../../..');
  loadDotEnv(path.join(rootDir, '.env'));

  const rawMode = (process.env.BRIDGE_MODE ?? 'auto').toLowerCase();
  const bridgeMode = rawMode === 'live' || rawMode === 'mock' ? rawMode : 'auto';
  const packId = process.env.PACK_ID || 'webmodpacks';
  const bridgeWsUrl = process.env.BRIDGE_WS_URL || 'ws://192.168.50.40:25565/ws';
  const rawToken = process.env.BRIDGE_TOKEN || '';
  const bridgeToken = rawToken === 'wmp-dev-token-change-me' ? '' : rawToken;
  const allowPrivateServers = process.env.ALLOW_PRIVATE_SERVERS === 'true';
  const cookieSecure = process.env.COOKIE_SECURE === 'true';
  const presetServers = parsePresetServers(process.env.PRESET_SERVERS, bridgeWsUrl, packId, bridgeToken);

  return {
    rootDir,
    dataDir: path.join(rootDir, 'data'),
    packId,
    gatewayHost: process.env.GATEWAY_HOST || '127.0.0.1',
    gatewayPort: Number(process.env.GATEWAY_PORT || 3081),
    adminHost: process.env.GATEWAY_ADMIN_HOST || '127.0.0.1',
    adminPort: Number(process.env.GATEWAY_ADMIN_PORT ?? 3082),
    bridgeMode,
    bridgeWsUrl,
    bridgeToken,
    allowPrivateServers,
    cookieSecure,
    presetServers,
    playerName: process.env.PLAYER_NAME || 'Huyil',
    playerUuid: process.env.PLAYER_UUID || '',
    assets: {
      sourceDir: process.env.MC_INSTANCE_DIR || process.env.NEOFORGE_DIR || process.env.ATM10SKY_DIR || '',
      iconExportsDir: process.env.MC_ICON_DIR || process.env.ATM10SKY_ICON_DIR || '',
      iconFluxDir: process.env.MC_ICONFLUX_DIR || process.env.ATM10SKY_ICONFLUX_DIR || '',
    },
    mcsm: {
      baseUrl: process.env.MCSM_BASE_URL || '',
      apiKey: process.env.MCSM_API_KEY || '',
      instanceUuid: process.env.MCSM_INSTANCE_UUID || '',
      daemonId: process.env.MCSM_DAEMON_ID || '',
      daemonUrl: process.env.MCSM_DAEMON_URL || '',
    },
  };
}
