import { useEffect, useRef, useState } from 'react';
import { useGameStore } from '../store/gameStore';

interface MicrosoftDeviceLoginProps {
  serverAddress?: string;
  onSuccess: () => void;
  onCancel?: () => void;
  compact?: boolean;
}

interface ActiveFlow {
  flowId: string;
  userCode: string;
  verificationUri: string;
  verificationUriComplete?: string;
  expiresAtMs: number;
  intervalSec: number;
}

export function MicrosoftDeviceLogin({
  serverAddress,
  onSuccess,
  onCancel,
  compact = false,
}: MicrosoftDeviceLoginProps) {
  const startMicrosoftLogin = useGameStore((s) => s.startMicrosoftLogin);
  const pollMicrosoftLogin = useGameStore((s) => s.pollMicrosoftLogin);

  const [starting, setStarting] = useState(false);
  const [flow, setFlow] = useState<ActiveFlow | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [remainingSec, setRemainingSec] = useState(0);
  const [statusText, setStatusText] = useState('等待在微软页面完成授权…');

  const timerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const onSuccessRef = useRef(onSuccess);
  onSuccessRef.current = onSuccess;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  // Live countdown
  useEffect(() => {
    if (!flow) return;
    const tick = () => {
      const left = Math.max(0, Math.ceil((flow.expiresAtMs - Date.now()) / 1000));
      setRemainingSec(left);
      if (left <= 0) {
        setFlow(null);
        setErr('设备验证码已过期，请重新获取');
      }
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [flow]);

  // Automatic polling loop
  useEffect(() => {
    if (!flow) return;
    let cancelled = false;
    let currentIntervalMs = Math.max(2, flow.intervalSec) * 1000;

    const scheduleNext = (delayMs: number) => {
      if (cancelled || !mountedRef.current) return;
      timerRef.current = window.setTimeout(async () => {
        if (cancelled || !mountedRef.current) return;
        setStatusText('正在查询微软授权状态…');
        const res = await pollMicrosoftLogin(flow.flowId, serverAddress);
        if (cancelled || !mountedRef.current) return;

        if (res.ok && res.status === 'complete') {
          setFlow(null);
          setErr(null);
          onSuccessRef.current();
          return;
        }
        if (res.ok && res.status === 'pending') {
          if (res.interval && res.interval > 0) {
            currentIntervalMs = Math.max(2, res.interval) * 1000;
          }
          setStatusText('等待在微软页面完成授权…');
          scheduleNext(currentIntervalMs);
          return;
        }
        setFlow(null);
        setErr(res.error || '微软登录未完成，请重试');
      }, delayMs);
    };

    scheduleNext(currentIntervalMs);
    return () => {
      cancelled = true;
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [flow, pollMicrosoftLogin, serverAddress]);

  const handleStart = async () => {
    setErr(null);
    setStarting(true);
    try {
      const res = await startMicrosoftLogin(serverAddress);
      if (!mountedRef.current) return;
      if (!res.ok || !res.flowId || !res.userCode) {
        setErr(res.error || '无法发起微软设备码登录');
        return;
      }
      setFlow({
        flowId: res.flowId,
        userCode: res.userCode,
        verificationUri: res.verificationUri || 'https://www.microsoft.com/link',
        verificationUriComplete: res.verificationUriComplete,
        expiresAtMs: Date.now() + (res.expiresIn ?? 900) * 1000,
        intervalSec: res.interval ?? 5,
      });
      setStatusText('等待在微软页面完成授权…');
    } finally {
      if (mountedRef.current) setStarting(false);
    }
  };

  const copyCode = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => {
        if (mountedRef.current) setCopied(false);
      }, 2000);
    } catch {
      // Ignore clipboard failures on non-HTTPS origins
    }
  };

  const handleCopyAndOpen = async () => {
    if (!flow) return;
    await copyCode(flow.userCode);
    const url = flow.verificationUriComplete || flow.verificationUri;
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  const mins = Math.floor(remainingSec / 60);
  const secs = remainingSec % 60;
  const countdownStr = `${mins}:${String(secs).padStart(2, '0')}`;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: compact ? 8 : 10 }}>
      {!flow ? (
        <>
          <div className="panel-sub" style={{ lineHeight: 1.5 }}>
            通过微软官方设备码授权登录正版 Minecraft Java 账号，使用 Mojang 正版 UUID 与服务器通信；即使与皮肤站游戏名相同，也会按 UUID 独立识别。
          </div>
          {err && (
            <div className="text-err" style={{ fontSize: 12, lineHeight: 1.45 }}>
              {err}
            </div>
          )}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            {onCancel && (
              <button type="button" className="mini-btn" onClick={onCancel}>
                取消
              </button>
            )}
            <button
              type="button"
              className={compact ? 'mini-btn accent' : 'primary-btn'}
              disabled={starting}
              onClick={() => void handleStart()}
            >
              {starting ? '正在获取验证码…' : '获取微软登录验证码'}
            </button>
          </div>
        </>
      ) : (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            padding: '10px 12px',
            borderRadius: 8,
            background: 'rgba(15, 23, 42, 0.55)',
            border: '1px solid rgba(56, 189, 248, 0.35)',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12 }}>
            <span style={{ color: '#93c5fd', fontWeight: 600 }}>步骤 1：复制下方验证码并打开微软页面</span>
            <span className="panel-sub">剩余 {countdownStr}</span>
          </div>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              padding: '8px 12px',
              borderRadius: 6,
              background: 'rgba(2, 6, 23, 0.7)',
              border: '1px solid rgba(148, 163, 184, 0.25)',
            }}
          >
            <code
              style={{
                fontSize: compact ? 18 : 22,
                fontWeight: 700,
                letterSpacing: '0.16em',
                color: '#f8fafc',
                userSelect: 'all',
              }}
            >
              {flow.userCode}
            </code>
            <button
              type="button"
              className="mini-btn"
              onClick={() => void copyCode(flow.userCode)}
            >
              {copied ? '✓ 已复制' : '复制'}
            </button>
          </div>
          <div className="panel-sub" style={{ fontSize: 11.5 }}>
            验证地址：
            <a
              href={flow.verificationUriComplete || flow.verificationUri}
              target="_blank"
              rel="noopener noreferrer"
              style={{ color: '#7dd3fc', textDecoration: 'underline', marginLeft: 4 }}
            >
              {flow.verificationUri}
            </a>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <span className="panel-sub" style={{ fontSize: 11.5, color: '#cbd5e1' }}>
              ⏳ {statusText}
            </span>
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                type="button"
                className="mini-btn"
                onClick={() => {
                  setFlow(null);
                  setErr(null);
                }}
              >
                取消
              </button>
              <button
                type="button"
                className={compact ? 'mini-btn accent' : 'primary-btn'}
                onClick={() => void handleCopyAndOpen()}
              >
                复制并打开微软登录页 ↗
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
