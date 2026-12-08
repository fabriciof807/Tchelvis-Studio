import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { IDockviewPanelProps } from 'dockview-react';
import { getEngineProfile, ipc } from '../types/ipc';
import { useWorkspaceStore } from '../store/workspaceStore';
import { useI18n } from '../i18n/useI18n';
import { hasForjaDemoFiles, resolveDetectedEntryFile } from '../utils/detectProjectStack';
import {
  ActivityIcon,
  CameraIcon,
  CodeIcon,
  CpuIcon,
  FileDiffIcon,
  GamepadIcon,
  GitBranchIcon,
  GitMergeIcon,
  MaximizeIcon,
  PauseIcon,
  PlayIcon,
  RefreshIcon,
  SlidersIcon,
  SquareIcon,
  TerminalIcon,
} from '../components/Icons';
import { ThemedSelect } from '../components/ThemedSelect';

interface HeatConfig {
  maxHeat: number;
  overheatThreshold: number;
  coolRatePerSec: number;
  dashHeatCost: number;
  attackHeatCost: number;
  overheatDamageMultiplier: number;
  arenaSpawnIntervalSec: number;
}

interface EntityDef {
  id: string;
  name: string;
  role: string;
  hp: number;
  attack: number;
  speed: number;
  heatCost: number;
}

interface ActiveEnemy {
  id: number;
  name: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  hp: number;
  maxHp: number;
  speed: number;
  radius: number;
  hitFlash: number;
}

interface PulseRing {
  x: number;
  y: number;
  radius: number;
  maxRadius: number;
  alpha: number;
  overheated: boolean;
}

interface Spark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  color: string;
}

const DEFAULT_HEAT_CONFIG: HeatConfig = {
  maxHeat: 100,
  overheatThreshold: 80,
  coolRatePerSec: 18,
  dashHeatCost: 14,
  attackHeatCost: 12,
  overheatDamageMultiplier: 1.45,
  arenaSpawnIntervalSec: 4.5,
};

const DEFAULT_ENTITIES: EntityDef[] = [
  { id: 'hero_forja', name: 'Cavaleiro da Forja', role: 'player', hp: 140, attack: 26, speed: 6.2, heatCost: 14 },
  { id: 'enemy_sentinel', name: 'Golem Sentinela', role: 'enemy', hp: 110, attack: 18, speed: 3.1, heatCost: 16 },
  { id: 'enemy_ember_hound', name: 'Cão de Brasa', role: 'enemy', hp: 65, attack: 14, speed: 5.4, heatCost: 10 },
];

export const PlaytestPreviewPanel: React.FC<IDockviewPanelProps> = () => {
  const { t } = useI18n();
  const workspace = useWorkspaceStore((s) => s.workspace);
  const fileTree = useWorkspaceStore((s) => s.fileTree);
  const dataVersion = useWorkspaceStore((s) => s.dataVersion);
  const appendConsoleLog = useWorkspaceStore((s) => s.appendConsoleLog);
  const requestOpenPanel = useWorkspaceStore((s) => s.requestOpenPanel);
  const openChatWithDraft = useWorkspaceStore((s) => s.openChatWithDraft);
  const pushToast = useWorkspaceStore((s) => s.pushToast);
  const workspaceFilters = useWorkspaceStore((s) => s.workspaceFilters);
  const updateWorkspaceFilters = useWorkspaceStore((s) => s.updateWorkspaceFilters);
  const setPreviewLightboxOpen = useWorkspaceStore((s) => s.setPreviewLightboxOpen);
  const startPreview = useWorkspaceStore((s) => s.startPreview);
  const startBranchPreview = useWorkspaceStore((s) => s.startBranchPreview);
  const stopPreview = useWorkspaceStore((s) => s.stopPreview);
  const previewStatus = useWorkspaceStore((s) => s.previewStatus);
  const previewBranch = useWorkspaceStore((s) => s.previewBranch);
  const gitBranches = useWorkspaceStore((s) => s.gitBranches);
  const openBranchReview = useWorkspaceStore((s) => s.openBranchReview);
  const nativeRunning = useWorkspaceStore((s) => s.nativeRunning);
  const lastNativeRun = useWorkspaceStore((s) => s.lastNativeRun);
  const updateProjectRunCommand = useWorkspaceStore((s) => s.updateProjectRunCommand);
  const redetectProjectStack = useWorkspaceStore((s) => s.redetectProjectStack);
  const runProjectCommand = useWorkspaceStore((s) => s.runProjectCommand);
  const openCommandInTerminal = useWorkspaceStore((s) => s.openCommandInTerminal);
  const openBottomTab = useWorkspaceStore((s) => s.openBottomTab);

  const localBranches = useMemo(
    () => (gitBranches?.branches ?? []).filter((b) => !b.is_remote),
    [gitBranches]
  );
  const baseBranchName = useMemo(() => {
    if (localBranches.some((b) => b.name === 'main')) return 'main';
    if (localBranches.some((b) => b.name === 'master')) return 'master';
    return 'main';
  }, [localBranches]);
  const [selectedBranch, setSelectedBranch] = useState<string>(
    workspaceFilters.playtestBranch || gitBranches?.current_branch || ''
  );
  const prevCurrentBranchRef = useRef<string | null | undefined>(gitBranches?.current_branch);

  useEffect(() => {
    const names = localBranches.map((b) => b.name);
    const current = gitBranches?.current_branch ?? null;
    if (current && prevCurrentBranchRef.current && current !== prevCurrentBranchRef.current && names.includes(current)) {
      prevCurrentBranchRef.current = current;
      setSelectedBranch(current);
      return;
    }
    prevCurrentBranchRef.current = current;
    if (selectedBranch && names.includes(selectedBranch)) return;
    if (workspaceFilters.playtestBranch && names.includes(workspaceFilters.playtestBranch)) {
      setSelectedBranch(workspaceFilters.playtestBranch);
    } else if (current) {
      setSelectedBranch(current);
    } else if (names.length > 0) {
      setSelectedBranch(names[0]);
    } else {
      setSelectedBranch('');
    }
  }, [gitBranches?.current_branch, localBranches, selectedBranch, workspaceFilters.playtestBranch]);

  const engineId = workspace?.project_config?.engine ?? 'web';
  const engineProfile = getEngineProfile(engineId);
  const hasForjaDemo = useMemo(() => hasForjaDemoFiles(fileTree), [fileTree]);
  const shouldDefaultToCanvas =
    engineId === 'web' && (hasForjaDemo || fileTree.length === 0);
  const entryFilePath = useMemo(
    () =>
      resolveDetectedEntryFile(
        fileTree,
        workspace?.project_config,
        engineProfile.entryFile
      ),
    [fileTree, workspace?.project_config, engineProfile.entryFile]
  );

  const [viewMode, setViewMode] = useState<'canvas' | 'runner'>(
    workspaceFilters.playtestViewMode || (shouldDefaultToCanvas ? 'canvas' : 'runner')
  );
  const [detectingStack, setDetectingStack] = useState(false);
  const [runCmdDraft, setRunCmdDraft] = useState(
    workspace?.project_config?.run_command || engineProfile.defaultRunCommand
  );
  const [buildCmdDraft, setBuildCmdDraft] = useState(
    workspace?.project_config?.build_command || engineProfile.defaultBuildCommand || ''
  );

  useEffect(() => {
    setViewMode(
      workspaceFilters.playtestViewMode || (shouldDefaultToCanvas ? 'canvas' : 'runner')
    );
    setRunCmdDraft(workspace?.project_config?.run_command || engineProfile.defaultRunCommand);
    setBuildCmdDraft(
      workspace?.project_config?.build_command || engineProfile.defaultBuildCommand || ''
    );
  }, [
    engineId,
    shouldDefaultToCanvas,
    workspace?.root_path,
    workspace?.project_config?.run_command,
    workspace?.project_config?.build_command,
    workspaceFilters.playtestViewMode,
    engineProfile.defaultRunCommand,
    engineProfile.defaultBuildCommand,
  ]);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const configRef = useRef<HeatConfig>(DEFAULT_HEAT_CONFIG);
  const entitiesRef = useRef<EntityDef[]>(DEFAULT_ENTITIES);
  const runningRef = useRef(true);
  const keysRef = useRef<Set<string>>(new Set());

  const [isRunning, setIsRunning] = useState(true);
  const [fillMode, setFillMode] = useState(false);
  const [hud, setHud] = useState({
    hp: 140,
    maxHp: 140,
    heat: 0,
    maxHeat: 100,
    overheated: false,
    score: 0,
    enemies: 0,
    fps: 60,
  });

  const worldRef = useRef({
    px: 400,
    py: 225,
    vx: 0,
    vy: 0,
    hp: 140,
    maxHp: 140,
    heat: 0,
    overheated: false,
    dashCooldown: 0,
    attackCooldown: 0,
    invulnTimer: 0,
    spawnTimer: 1.2,
    score: 0,
    nextEnemyId: 1,
    enemies: [] as ActiveEnemy[],
    pulses: [] as PulseRing[],
    sparks: [] as Spark[],
  });

  const spawnEnemy = useCallback((w: number, h: number) => {
    const enemyDefs = entitiesRef.current.filter((e) => e.role === 'enemy' || e.role === 'boss');
    const pool = enemyDefs.length > 0 ? enemyDefs : DEFAULT_ENTITIES.slice(1);
    const chosen = pool[Math.floor(Math.random() * pool.length)];
    const edge = Math.floor(Math.random() * 4);
    let x = 40;
    let y = 40;
    if (edge === 0) {
      x = Math.random() * (w - 80) + 40;
      y = 32;
    } else if (edge === 1) {
      x = w - 32;
      y = Math.random() * (h - 80) + 40;
    } else if (edge === 2) {
      x = Math.random() * (w - 80) + 40;
      y = h - 32;
    } else {
      x = 32;
      y = Math.random() * (h - 80) + 40;
    }
    const world = worldRef.current;
    world.enemies.push({
      id: world.nextEnemyId++,
      name: chosen.name,
      x,
      y,
      vx: 0,
      vy: 0,
      hp: Math.max(20, chosen.hp),
      maxHp: Math.max(20, chosen.hp),
      speed: Math.max(1.2, chosen.speed) * 20,
      radius: chosen.role === 'boss' ? 20 : 14,
      hitFlash: 0,
    });
  }, []);

  const resetArena = useCallback(() => {
    const playerDef = entitiesRef.current.find((e) => e.role === 'player') ?? DEFAULT_ENTITIES[0];
    const world = worldRef.current;
    world.px = 400;
    world.py = 225;
    world.vx = 0;
    world.vy = 0;
    world.hp = playerDef.hp;
    world.maxHp = playerDef.hp;
    world.heat = 0;
    world.overheated = false;
    world.dashCooldown = 0;
    world.attackCooldown = 0;
    world.invulnTimer = 0;
    world.spawnTimer = 0.8;
    world.score = 0;
    world.enemies = [];
    world.pulses = [];
    world.sparks = [];
    spawnEnemy(800, 450);
    spawnEnemy(800, 450);
    appendConsoleLog('info', 'preview', t('playtest.logArenaReset'));
  }, [appendConsoleLog, spawnEnemy, t]);

  // Load live JSON config & entity balance data whenever dataVersion changes
  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      ipc.readMarkdownFile('data/heat-config.json').then((r) => r.content).catch(() => ''),
      ipc.readMarkdownFile('data/entities.json').then((r) => r.content).catch(() => ''),
    ]).then(([heatRaw, entitiesRaw]) => {
      if (cancelled) return;
      if (heatRaw) {
        try {
          const parsed = JSON.parse(heatRaw) as Partial<HeatConfig>;
          configRef.current = { ...DEFAULT_HEAT_CONFIG, ...parsed };
        } catch {
          // keep previous valid config
        }
      }
      if (entitiesRaw) {
        try {
          const parsed = JSON.parse(entitiesRaw) as EntityDef[];
          if (Array.isArray(parsed) && parsed.length > 0) {
            entitiesRef.current = parsed;
            const player = parsed.find((e) => e.role === 'player');
            if (player && typeof player.hp === 'number') {
              const prevMax = worldRef.current.maxHp;
              worldRef.current.maxHp = player.hp;
              worldRef.current.hp =
                prevMax !== player.hp ? player.hp : Math.min(worldRef.current.hp, player.hp);
            }
            const enemiesByName = new Map(
              parsed.filter((e) => e.role !== 'player').map((e) => [e.name, e])
            );
            for (const enemy of worldRef.current.enemies) {
              const updated = enemiesByName.get(enemy.name);
              if (updated && typeof updated.hp === 'number') {
                const ratio = enemy.maxHp > 0 ? enemy.hp / enemy.maxHp : 1;
                enemy.maxHp = updated.hp;
                enemy.hp = Math.max(1, Math.round(updated.hp * ratio));
              }
            }
          }
        } catch {
          // keep previous entities
        }
      }
      if (dataVersion > 0) {
        appendConsoleLog(
          'success',
          'preview',
          t('playtest.logHotReload', {
            maxHeat: configRef.current.maxHeat,
            mult: configRef.current.overheatDamageMultiplier,
          })
        );
      }
    });
    return () => {
      cancelled = true;
    };
  }, [dataVersion, appendConsoleLog, t]);

  useEffect(() => {
    runningRef.current = isRunning;
  }, [isRunning]);

  const triggerPulseAttack = useCallback(() => {
    const world = worldRef.current;
    const cfg = configRef.current;
    if (world.attackCooldown > 0) return;

    const playerDef = entitiesRef.current.find((e) => e.role === 'player') ?? DEFAULT_ENTITIES[0];
    const wasOverheated = world.overheated;
    world.heat = Math.min(cfg.maxHeat, world.heat + cfg.attackHeatCost);
    world.overheated = world.heat >= cfg.overheatThreshold;
    world.attackCooldown = 0.28;

    if (!wasOverheated && world.overheated) {
      appendConsoleLog(
        'warn',
        'preview',
        t('playtest.logOverheat', {
          heat: Math.round(world.heat),
          maxHeat: cfg.maxHeat,
          mult: cfg.overheatDamageMultiplier,
        })
      );
    }

    const pulseRadius = world.overheated ? 128 : 96;
    const baseDmg = playerDef.attack;
    const dmg = Math.round(baseDmg * (world.overheated ? cfg.overheatDamageMultiplier : 1));

    world.pulses.push({
      x: world.px,
      y: world.py,
      radius: 18,
      maxRadius: pulseRadius,
      alpha: 0.9,
      overheated: world.overheated,
    });

    for (let i = world.enemies.length - 1; i >= 0; i -= 1) {
      const en = world.enemies[i];
      const dx = en.x - world.px;
      const dy = en.y - world.py;
      const dist = Math.hypot(dx, dy);
      if (dist <= pulseRadius + en.radius) {
        en.hp -= dmg;
        en.hitFlash = 0.16;
        const push = dist > 1 ? 160 / dist : 1;
        en.vx += dx * push;
        en.vy += dy * push;
        for (let s = 0; s < 6; s += 1) {
          const ang = Math.random() * Math.PI * 2;
          const spd = 40 + Math.random() * 90;
          world.sparks.push({
            x: en.x,
            y: en.y,
            vx: Math.cos(ang) * spd,
            vy: Math.sin(ang) * spd,
            life: 0.32,
            color: world.overheated ? '#f59e0b' : '#6e8bff',
          });
        }
        if (en.hp <= 0) {
          world.score += 100;
          appendConsoleLog('success', 'preview', t('playtest.logEnemyDefeated', { name: en.name }));
          world.enemies.splice(i, 1);
        }
      }
    }
  }, [appendConsoleLog, t]);

  const triggerDash = useCallback(() => {
    const world = worldRef.current;
    const cfg = configRef.current;
    if (world.dashCooldown > 0) return;

    const keys = keysRef.current;
    let dx = 0;
    let dy = 0;
    if (keys.has('w') || keys.has('arrowup')) dy -= 1;
    if (keys.has('s') || keys.has('arrowdown')) dy += 1;
    if (keys.has('a') || keys.has('arrowleft')) dx -= 1;
    if (keys.has('d') || keys.has('arrowright')) dx += 1;
    if (dx === 0 && dy === 0) dx = 1;
    const len = Math.hypot(dx, dy) || 1;
    world.vx = (dx / len) * 520;
    world.vy = (dy / len) * 520;
    world.dashCooldown = 0.42;
    world.heat = Math.min(cfg.maxHeat, world.heat + cfg.dashHeatCost);
    world.overheated = world.heat >= cfg.overheatThreshold;
  }, []);

  // Main animation loop (active only when Web Canvas Arena mode is shown)
  useEffect(() => {
    if (viewMode !== 'canvas') return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const W = 800;
    const H = 450;
    canvas.width = W;
    canvas.height = H;

    if (worldRef.current.enemies.length === 0) {
      spawnEnemy(W, H);
      spawnEnemy(W, H);
    }

    let rafId = 0;
    let lastTime = performance.now();
    let hudTimer = 0;

    const tick = (now: number) => {
      const rawDt = (now - lastTime) / 1000;
      const dt = Math.min(0.05, Math.max(0.001, rawDt));
      lastTime = now;

      const world = worldRef.current;
      const cfg = configRef.current;
      const playerDef = entitiesRef.current.find((e) => e.role === 'player') ?? DEFAULT_ENTITIES[0];

      if (runningRef.current) {
        const keys = keysRef.current;
        let mx = 0;
        let my = 0;
        if (keys.has('w') || keys.has('arrowup')) my -= 1;
        if (keys.has('s') || keys.has('arrowdown')) my += 1;
        if (keys.has('a') || keys.has('arrowleft')) mx -= 1;
        if (keys.has('d') || keys.has('arrowright')) mx += 1;

        const moveSpeed = playerDef.speed * 34;
        if (mx !== 0 || my !== 0) {
          const len = Math.hypot(mx, my);
          world.px += (mx / len) * moveSpeed * dt;
          world.py += (my / len) * moveSpeed * dt;
        }

        world.px += world.vx * dt;
        world.py += world.vy * dt;
        world.vx *= Math.pow(0.04, dt);
        world.vy *= Math.pow(0.04, dt);
        world.px = Math.max(24, Math.min(W - 24, world.px));
        world.py = Math.max(24, Math.min(H - 24, world.py));

        world.dashCooldown = Math.max(0, world.dashCooldown - dt);
        world.attackCooldown = Math.max(0, world.attackCooldown - dt);
        world.invulnTimer = Math.max(0, world.invulnTimer - dt);

        world.heat = Math.max(0, world.heat - cfg.coolRatePerSec * dt);
        world.overheated = world.heat >= cfg.overheatThreshold;

        world.spawnTimer -= dt;
        if (world.spawnTimer <= 0 && world.enemies.length < 7) {
          spawnEnemy(W, H);
          world.spawnTimer = Math.max(1.2, cfg.arenaSpawnIntervalSec);
        }

        for (const en of world.enemies) {
          const dx = world.px - en.x;
          const dy = world.py - en.y;
          const dist = Math.hypot(dx, dy) || 1;
          en.x += ((dx / dist) * en.speed + en.vx) * dt;
          en.y += ((dy / dist) * en.speed + en.vy) * dt;
          en.vx *= Math.pow(0.08, dt);
          en.vy *= Math.pow(0.08, dt);
          en.hitFlash = Math.max(0, en.hitFlash - dt);

          if (dist < en.radius + 14 && world.invulnTimer <= 0) {
            world.hp = Math.max(0, world.hp - 12);
            world.invulnTimer = 0.7;
            if (world.hp <= 0) {
              appendConsoleLog('error', 'preview', t('playtest.logHeroDefeated'));
              resetArena();
              break;
            }
          }
        }

        for (let i = world.pulses.length - 1; i >= 0; i -= 1) {
          const p = world.pulses[i];
          p.radius += (p.maxRadius - p.radius) * Math.min(1, dt * 11);
          p.alpha -= dt * 2.6;
          if (p.alpha <= 0) world.pulses.splice(i, 1);
        }

        for (let i = world.sparks.length - 1; i >= 0; i -= 1) {
          const s = world.sparks[i];
          s.x += s.vx * dt;
          s.y += s.vy * dt;
          s.life -= dt;
          if (s.life <= 0) world.sparks.splice(i, 1);
        }
      }

      // Render volcanic basalt arena
      ctx.fillStyle = '#0e1015';
      ctx.fillRect(0, 0, W, H);

      // Subtle forge floor grid
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.045)';
      ctx.lineWidth = 1;
      for (let gx = 40; gx < W; gx += 40) {
        ctx.beginPath();
        ctx.moveTo(gx, 0);
        ctx.lineTo(gx, H);
        ctx.stroke();
      }
      for (let gy = 40; gy < H; gy += 40) {
        ctx.beginPath();
        ctx.moveTo(0, gy);
        ctx.lineTo(W, gy);
        ctx.stroke();
      }

      // Arena perimeter ring
      ctx.strokeStyle = 'rgba(229, 169, 60, 0.18)';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(18, 18, W - 36, H - 36);

      // Pulses
      for (const p of world.pulses) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
        ctx.strokeStyle = p.overheated
          ? `rgba(245, 158, 11, ${p.alpha})`
          : `rgba(110, 139, 255, ${p.alpha})`;
        ctx.lineWidth = p.overheated ? 3.5 : 2.2;
        ctx.stroke();
      }

      // Sparks
      for (const s of world.sparks) {
        ctx.fillStyle = s.color;
        ctx.globalAlpha = Math.max(0, s.life * 3);
        ctx.fillRect(s.x - 2, s.y - 2, 4, 4);
      }
      ctx.globalAlpha = 1;

      // Enemies
      for (const en of world.enemies) {
        ctx.beginPath();
        ctx.arc(en.x, en.y, en.radius, 0, Math.PI * 2);
        ctx.fillStyle = en.hitFlash > 0 ? '#f8fafc' : '#2a2226';
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = en.hitFlash > 0 ? '#f59e0b' : '#ef5350';
        ctx.stroke();

        // Enemy HP bar
        const barW = 28;
        ctx.fillStyle = 'rgba(0,0,0,0.6)';
        ctx.fillRect(en.x - barW / 2, en.y - en.radius - 9, barW, 3);
        ctx.fillStyle = '#ef5350';
        ctx.fillRect(
          en.x - barW / 2,
          en.y - en.radius - 9,
          barW * Math.max(0, en.hp / en.maxHp),
          3
        );
      }

      // Player
      ctx.beginPath();
      ctx.arc(world.px, world.py, 14, 0, Math.PI * 2);
      ctx.fillStyle = world.overheated ? '#e5a93c' : '#6e8bff';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = world.invulnTimer > 0 ? '#ffffff' : '#f3f5f8';
      ctx.stroke();

      // In-canvas minimal HUD bars (top-left)
      const hpRatio = Math.max(0, world.hp / Math.max(1, world.maxHp));
      const heatRatio = Math.max(0, Math.min(1, world.heat / Math.max(1, cfg.maxHeat)));
      ctx.fillStyle = 'rgba(14, 15, 18, 0.82)';
      ctx.fillRect(24, 24, 184, 44);
      ctx.strokeStyle = 'rgba(255,255,255,0.09)';
      ctx.lineWidth = 1;
      ctx.strokeRect(24, 24, 184, 44);

      ctx.fillStyle = '#252932';
      ctx.fillRect(34, 34, 164, 7);
      ctx.fillStyle = '#34c77b';
      ctx.fillRect(34, 34, 164 * hpRatio, 7);

      ctx.fillStyle = '#252932';
      ctx.fillRect(34, 50, 164, 7);
      ctx.fillStyle = world.overheated ? '#ef5350' : '#e5a93c';
      ctx.fillRect(34, 50, 164 * heatRatio, 7);

      // Overheat threshold tick
      const threshX = 34 + 164 * Math.min(1, cfg.overheatThreshold / Math.max(1, cfg.maxHeat));
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(threshX, 49, 1.5, 9);

      hudTimer += dt;
      if (hudTimer >= 0.12) {
        hudTimer = 0;
        setHud({
          hp: Math.round(world.hp),
          maxHp: Math.round(world.maxHp),
          heat: Math.round(world.heat),
          maxHeat: Math.round(cfg.maxHeat),
          overheated: world.overheated,
          score: world.score,
          enemies: world.enemies.length,
          fps: Math.round(1 / dt),
        });
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [viewMode, appendConsoleLog, resetArena, spawnEnemy, t]);

  // Scoped keyboard handlers when canvas container is focused
  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const key = e.key.toLowerCase();
    if (['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(key)) {
      e.preventDefault();
      keysRef.current.add(key);
    } else if (key === ' ') {
      e.preventDefault();
      triggerDash();
    } else if (key === 'f') {
      e.preventDefault();
      triggerPulseAttack();
    }
  };

  const handleKeyUp = (e: React.KeyboardEvent<HTMLDivElement>) => {
    keysRef.current.delete(e.key.toLowerCase());
  };

  const handleCaptureFrame = async () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    try {
      const dataUrl = canvas.toDataURL('image/png');
      const base64 = dataUrl.split(',')[1] ?? '';
      const filename = `playtest-${Date.now()}.png`;
      const saved = await ipc.saveCapture(filename, base64);
      openChatWithDraft({
        attachments: [
          {
            type: 'staging_capture',
            image_path: saved.rel_path,
            user_note: t('playtest.captureNote'),
          },
        ],
        focus: true,
      });
      pushToast({
        kind: 'success',
        title: t('toast.attachedToChat', {
          label: saved.rel_path.split('/').pop() ?? saved.rel_path,
        }),
      });
      appendConsoleLog('success', 'preview', t('playtest.logFrameCaptured', { path: saved.rel_path }));
    } catch (err) {
      appendConsoleLog(
        'error',
        'preview',
        t('playtest.logCaptureFailed'),
        err instanceof Error ? err.message : String(err)
      );
    }
  };

  const handleLaunchPreview = async () => {
    if (selectedBranch) {
      await startBranchPreview(selectedBranch);
    } else {
      await startPreview('main');
    }
  };

  const handleOpenLightbox = () => {
    if (previewStatus?.running && previewStatus.engine === 'web') {
      setPreviewLightboxOpen(true);
    } else {
      void handleLaunchPreview();
    }
  };

  const handleExecuteNativeRun = async (commandToRun?: string) => {
    const cmd = (commandToRun ?? runCmdDraft).trim();
    updateProjectRunCommand(runCmdDraft, buildCmdDraft);
    await runProjectCommand(cmd, selectedBranch || null);
  };

  const handleRedetectStack = async () => {
    setDetectingStack(true);
    try {
      await redetectProjectStack(true);
    } finally {
      setDetectingStack(false);
    }
  };

  return (
    <div className="panel-shell">
      <div className="panel-toolbar">
        <div className="panel-toolbar-left">
          {viewMode === 'runner' ? <CpuIcon size={14} /> : <GamepadIcon size={14} />}
          <span className="file-path-label">
            {viewMode === 'runner'
              ? `Runner · ${engineProfile.label}`
              : `${t('playtest.tabTitle')} · ${workspace?.name ?? 'Studio'}`}
          </span>
          {viewMode === 'canvas' ? (
            <span className="muted-text tabular-num" style={{ fontSize: 11.5 }}>
              {t('playtest.hudStats', {
                fps: hud.fps,
                enemies: hud.enemies,
                score: hud.score,
              })}
            </span>
          ) : (
            <span className="muted-text" style={{ fontSize: 11.5 }}>
              {engineProfile.language} · {lastNativeRun ? `exit ${lastNativeRun.exit_code}` : t('playtest.ready')}
            </span>
          )}
        </div>
        <div className="panel-toolbar-right">
          <button
            type="button"
            className="btn-ghost-sm inline-icon-btn"
            data-testid="detect-stack-btn"
            disabled={detectingStack}
            onClick={() => void handleRedetectStack()}
            title={t('playtest.detectStackTooltip')}
          >
            <RefreshIcon size={12} />
            <span>{t('playtest.detectStack')}</span>
          </button>

          <div className="explorer-mode-tabs" role="group" aria-label={t('playtest.modeAria')}>
            <button
              type="button"
              className={`filter-seg-btn ${viewMode === 'canvas' ? 'active' : ''}`}
              onClick={() => {
                setViewMode('canvas');
                updateWorkspaceFilters({ playtestViewMode: 'canvas' });
              }}
            >
              {t('playtest.webArena')}
            </button>
            <button
              type="button"
              className={`filter-seg-btn ${viewMode === 'runner' ? 'active' : ''}`}
              onClick={() => {
                setViewMode('runner');
                updateWorkspaceFilters({ playtestViewMode: 'runner' });
              }}
            >
              {t('playtest.nativeRunner')}
            </button>
          </div>

          {viewMode === 'canvas' ? (
            <>
              <button
                type="button"
                className="btn-ghost-sm inline-icon-btn"
                onClick={() => setIsRunning((r) => !r)}
              >
                {isRunning ? <PauseIcon size={12} /> : <PlayIcon size={12} />}
                <span>{isRunning ? t('playtest.pause') : t('playtest.resume')}</span>
              </button>
              <button
                type="button"
                className="btn-ghost-sm inline-icon-btn"
                onClick={resetArena}
                title={t('playtest.resetTooltip')}
              >
                <RefreshIcon size={12} />
                <span>{t('playtest.reset')}</span>
              </button>
              <button
                type="button"
                className="btn-ghost-sm"
                onClick={() => setFillMode((v) => !v)}
              >
                {fillMode ? '16:9' : t('playtest.freeMode')}
              </button>
              <button
                type="button"
                className="btn-ghost-sm inline-icon-btn"
                onClick={() =>
                  requestOpenPanel('gamedata', 'heat-config.json', {
                    relPath: 'data/heat-config.json',
                  })
                }
                title={t('playtest.balanceTooltip')}
              >
                <SlidersIcon size={12} />
                <span>{t('playtest.balance')}</span>
              </button>
              <button
                type="button"
                className="btn-ghost-sm inline-icon-btn"
                onClick={() => void handleCaptureFrame()}
                title={t('playtest.captureTooltip')}
              >
                <CameraIcon size={12} />
              </button>
              <button
                type="button"
                className="btn-ghost-sm inline-icon-btn"
                onClick={handleOpenLightbox}
                title={t('playtest.lightboxTooltip')}
              >
                <MaximizeIcon size={12} />
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="btn-ghost-sm inline-icon-btn"
                onClick={() =>
                  requestOpenPanel(
                    'code',
                    entryFilePath.split('/').pop() ?? entryFilePath,
                    { relPath: entryFilePath }
                  )
                }
                title={t('playtest.openEntryTooltip', { file: entryFilePath })}
              >
                <CodeIcon size={12} />
                <span>{entryFilePath}</span>
              </button>
              <button
                type="button"
                className="btn-ghost-sm inline-icon-btn"
                onClick={() => openBottomTab('console')}
                title={t('playtest.consoleTooltip')}
              >
                <ActivityIcon size={12} />
                <span>{t('bottom.consoleVisual')}</span>
              </button>
              <button
                type="button"
                className="btn-ghost-sm inline-icon-btn"
                onClick={() => openCommandInTerminal(runCmdDraft)}
                title={t('playtest.terminalTooltip')}
              >
                <TerminalIcon size={12} />
                <span>{t('drawer.terminal')}</span>
              </button>
            </>
          )}
        </div>
      </div>

      {gitBranches?.is_git_repo && localBranches.length > 0 && (
        <div className="playtest-branch-bar" data-testid="playtest-branch-bar">
          <div className="playtest-branch-bar-left">
            <GitBranchIcon size={13} />
            <span className="playtest-branch-bar-label">{t('git.playtestBranchLabel')}:</span>
            <ThemedSelect
              className="themed-select-sm playtest-branch-select"
              testId="playtest-branch-select"
              ariaLabel={t('git.playtestBranchLabel')}
              value={selectedBranch}
              mono
              searchable
              options={localBranches.map((b) => ({
                value: b.name,
                label: `${b.name}${b.is_current ? ' *' : ''}`,
                mono: true,
              }))}
              onChange={(next) => {
                setSelectedBranch(next);
                updateWorkspaceFilters({ playtestBranch: next });
              }}
            />
            {previewStatus?.running && previewBranch && (
              <span className="branch-stat-chip running" data-testid="playtest-running-branch-badge">
                {t('git.runningBranch', { branch: previewBranch })}
              </span>
            )}
          </div>
          <div className="playtest-branch-bar-right">
            <button
              type="button"
              className="btn-ghost-sm inline-icon-btn"
              data-testid="playtest-branch-play-btn"
              disabled={!selectedBranch || nativeRunning}
              onClick={() => void handleLaunchPreview()}
              title={t('git.playBranchTooltip')}
            >
              <PlayIcon size={11} />
              <span>{t('git.playBranch')}</span>
            </button>
            <button
              type="button"
              className="btn-ghost-sm inline-icon-btn"
              data-testid="playtest-branch-diff-btn"
              disabled={!selectedBranch}
              onClick={() => selectedBranch && openBranchReview(selectedBranch)}
              title={t('git.reviewBranchTooltip')}
            >
              <FileDiffIcon size={12} />
              <span>{t('git.reviewBranch')}</span>
            </button>
            {selectedBranch && selectedBranch !== baseBranchName && (
              <button
                type="button"
                className="btn-primary-sm inline-icon-btn"
                data-testid="playtest-branch-merge-btn"
                onClick={() => openBranchReview(selectedBranch)}
                title={t('git.mergeIntoMain', { base: baseBranchName })}
              >
                <GitMergeIcon size={12} />
                <span>{t('git.mergeIntoMainShort', { base: baseBranchName })}</span>
              </button>
            )}
          </div>
        </div>
      )}

      {viewMode === 'canvas' ? (
        <div
          className="playtest-stage-wrap"
          tabIndex={0}
          onKeyDown={handleKeyDown}
          onKeyUp={handleKeyUp}
          onBlur={() => keysRef.current.clear()}
        >
          <div className={`playtest-canvas-frame ${fillMode ? 'fill-mode' : ''}`}>
            <canvas
              ref={canvasRef}
              className="playtest-canvas"
              onClick={triggerPulseAttack}
            />
          </div>

          <div className="playtest-hud-strip">
            <span>
              {t('playtest.hudBar', {
                hp: hud.hp,
                maxHp: hud.maxHp,
                heat: hud.heat,
                maxHeat: hud.maxHeat,
              })}
              {hud.overheated ? t('playtest.hudOverheated') : ''}
            </span>
            <span>{t('playtest.hudControls')}</span>
          </div>
        </div>
      ) : (
        <div className="native-runner-stage">
          <div className="native-runner-card">
            <div className="native-runner-head">
              <div>
                <div className="native-runner-title">
                  {engineProfile.label} · {engineProfile.language}
                </div>
                <div className="muted-text" style={{ fontSize: 12 }}>
                  {t(`engine.${engineProfile.id}.desc` as const)}
                </div>
                {workspace?.project_config?.detected_from && (
                  <div
                    className="runner-detected-badge"
                    data-testid="detected-stack-badge"
                  >
                    {t('playtest.detectedFrom', {
                      source: workspace.project_config.detected_from,
                    })}
                  </div>
                )}
              </div>
              <div className="native-runner-head-actions">
                {(engineId === 'godot' || engineId === 'web') && (
                  previewStatus?.running ? (
                    <button
                      type="button"
                      className="btn-ghost-sm inline-icon-btn"
                      data-testid="stop-preview-btn"
                      onClick={() => void stopPreview()}
                    >
                      <SquareIcon size={11} />
                      <span>{t('playtest.stopPreview')}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn-primary-sm inline-icon-btn"
                      data-testid="launch-engine-preview-btn"
                      onClick={() => void handleLaunchPreview()}
                    >
                      <GamepadIcon size={12} />
                      <span>
                        {engineId === 'godot'
                          ? t('playtest.launchGodot')
                          : t('playtest.launchWebPreview')}
                      </span>
                    </button>
                  )
                )}
                <span
                  className={`runner-status-text ${
                    previewStatus?.running || nativeRunning
                      ? 'running'
                      : lastNativeRun
                        ? lastNativeRun.ok
                          ? 'ok'
                          : 'err'
                        : 'idle'
                  }`}
                >
                  {previewStatus?.running
                    ? t('playtest.previewRunningPid', {
                        engine: previewStatus.engine,
                        pid: previewStatus.pid ?? '-',
                      })
                    : nativeRunning
                      ? t('playtest.running')
                      : lastNativeRun
                        ? lastNativeRun.ok
                          ? t('playtest.doneStatus', { ms: lastNativeRun.duration_ms })
                          : t('playtest.errorStatus', { code: lastNativeRun.exit_code })
                        : t('playtest.readyToRun')}
                </span>
              </div>
            </div>

            <div className="native-runner-form">
              <label className="native-runner-field">
                <span className="native-runner-label">{t('playtest.runCmdLabel')}</span>
                <div className="native-runner-input-row">
                  <input
                    type="text"
                    className="studio-input studio-input-mono"
                    value={runCmdDraft}
                    onChange={(e) => setRunCmdDraft(e.target.value)}
                    placeholder={engineProfile.defaultRunCommand}
                  />
                  <button
                    type="button"
                    className="btn-primary-sm inline-icon-btn"
                    disabled={nativeRunning || !runCmdDraft.trim()}
                    onClick={() => void handleExecuteNativeRun(runCmdDraft)}
                  >
                    <PlayIcon size={12} />
                    <span>{nativeRunning ? t('playtest.runningBtn') : t('playtest.runBtn')}</span>
                  </button>
                </div>
              </label>

              <label className="native-runner-field">
                <span className="native-runner-label">{t('playtest.buildCmdLabel')}</span>
                <div className="native-runner-input-row">
                  <input
                    type="text"
                    className="studio-input studio-input-mono"
                    value={buildCmdDraft}
                    onChange={(e) => setBuildCmdDraft(e.target.value)}
                    placeholder={engineProfile.defaultBuildCommand ?? 'make / cargo build'}
                  />
                  <button
                    type="button"
                    className="btn-ghost-sm"
                    disabled={nativeRunning || !buildCmdDraft.trim()}
                    onClick={() => void handleExecuteNativeRun(buildCmdDraft)}
                  >
                    {t('playtest.buildBtn')}
                  </button>
                </div>
              </label>
            </div>

            <div className="native-runner-output">
              <div className="native-runner-output-head">
                <span>{t('playtest.recentOutput')}</span>
                <button
                  type="button"
                  className="btn-ghost-sm"
                  style={{ padding: '2px 8px', fontSize: 11 }}
                  onClick={() => openCommandInTerminal(runCmdDraft)}
                >
                  {t('playtest.runInPty')}
                </button>
              </div>
              <div className="native-runner-log-list">
                {!lastNativeRun ? (
                  <div className="muted-text" style={{ fontSize: 12, padding: '8px 0' }}>
                    {t('playtest.runnerEmptyHint', {
                      cmd: runCmdDraft || engineProfile.defaultRunCommand,
                    })}
                  </div>
                ) : (
                  lastNativeRun.logs.map((item, idx) => (
                    <div key={`${item.line}-${idx}`} className={`runner-log-line level-${item.level}`}>
                      {item.line}
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
