/**
 * Versus 1v1 Lobby — Preact DOM replacement for LobbyScene.ts.
 *
 * State machine (mirrors the original scene):
 *   'intro'  → HOST / JOIN / Manual buttons
 *   'host'   → show room code, wait for joiner (auto or manual)
 *   'join'   → room-code input (auto) or paste-offer (manual)
 *   'setup'  → map + difficulty (host-only) + faction picker
 *
 * The VersusManager is created when the user commits to Host or Join,
 * and lives in a ref so callbacks (onMessage, onConnectionChange) always
 * see the current instance. On unmount we tear it down *unless* the user
 * successfully launched a game — in that case the manager has been
 * stashed in `game.registry` and GameScene picks it up.
 */
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { Header } from '../components/Header';
import { UIBridge } from '../UIBridge';
import { VersusManager } from '../../systems/multiplayer/VersusManager';
import { SignalingClient } from '../../systems/multiplayer/SignalingClient';
import { GameMessage } from '../../systems/multiplayer/MessageProtocol';
import { MapId, MapDefinition, MAP_ORDER, MAPS } from '../../data/Maps';
import { MapStorage, MapJSON } from '../../systems/MapStorage';
import { DifficultyLevel } from '../../data/Difficulty';
import { FACTION_ORDER, FACTIONS, FactionId } from '../../data/Factions';
import { Analytics } from '../../systems/AnalyticsClient';
import { TutorialManager } from '../../systems/Tutorial/TutorialManager';
import type { PolicyWeights } from '../../systems/bots/brains/RLBrain';
import { loadScorerModel } from '../../systems/bots/brains/scorerModelLoader';
import { rlPolicyFiles } from '../../systems/bots/rlPolicyFiles';

type Phase = 'intro' | 'host' | 'join' | 'setup';

/** RL policies served from public/rl-policies/ (one per fixed-roster
 *  faction, uniform naming). Fetched on demand when the player picks
 *  an RL CPU opponent. The app may be deployed under a sub-path
 *  (vite.config.ts base, e.g. /tower_defence/), so resolve against
 *  Vite's BASE_URL rather than the site root. */
const RL_POLICY_BASE = `${(import.meta as any).env?.BASE_URL ?? '/'}`.replace(/\/$/, '') + '/rl-policies';

async function fetchPolicyFile(name: string): Promise<PolicyWeights | null> {
  try {
    const res = await fetch(`${RL_POLICY_BASE}/${name}`);
    if (!res.ok) return null;
    // A dev server may answer a missing file with index.html (200), which
    // fails to parse here and falls through to null.
    return (await res.json()) as PolicyWeights;
  } catch {
    return null;
  }
}

/** Load the first policy file available for the faction (see rlPolicyFiles).
 *  Schema-2 files carry their own play settings. */
async function fetchRLPolicy(faction: string): Promise<PolicyWeights | null> {
  for (const file of rlPolicyFiles(faction)) {
    const policy = await fetchPolicyFile(file);
    if (policy) return policy;
  }
  return null;
}

/** Heuristic brains that are faction specialists (their strategy is
 *  hardcoded for one roster). */
const SPECIALIST_BRAINS: Record<string, FactionId> = {
  harmonic: 'harmonic',
  nature: 'nature',
  psionic: 'psionic',
};

/** CPU brain choices offered in the Versus setup screen. */
const CPU_BRAIN_OPTIONS: { id: string; label: string; rl: boolean }[] = [
  { id: 'balanced', label: 'Balanced (default)', rl: false },
  { id: 'harmonic', label: 'Harmonic specialist', rl: false },
  { id: 'nature', label: 'Nature specialist', rl: false },
  { id: 'psionic', label: 'Psionic specialist', rl: false },
  ...FACTION_ORDER
    .filter(f => f !== 'chaos' && f !== 'random' && f !== 'coalition')
    .map(f => ({ id: `rl-${f}`, label: `RL ${FACTIONS[f].name}`, rl: true })),
];

const DIFF_COLOR: Record<DifficultyLevel, string> = {
  easy: '#44ff44', normal: '#ffaa44', hard: '#ff4444', insane: '#ff00ff',
};

function hex(n: number): string { return '#' + n.toString(16).padStart(6, '0'); }

export function LobbyScreen() {
  const versusRef = useRef<VersusManager | null>(null);
  const signalingRef = useRef<SignalingClient | null>(null);
  // Set to true on successful launchGame — disables the unmount-cleanup
  // so the manager survives into GameScene.
  const launchedRef = useRef(false);

  const [phase, setPhase] = useState<Phase>('intro');
  const [isHost, setIsHost] = useState(false);
  const [useManual, setUseManual] = useState(false);
  const [status, setStatus] = useState('');
  const [roomCode, setRoomCode] = useState<string | null>(null);
  const [codeInput, setCodeInput] = useState('');
  const [selectedMap, setSelectedMap] = useState<MapId>('plains');
  const [selectedDifficulty, setSelectedDifficulty] = useState<DifficultyLevel>('normal');
  const [myFaction, setMyFaction] = useState<FactionId | null>(null);
  // CPU-opponent brain selection (Versus "VS CPU" flow only).
  const [cpuMode, setCpuMode] = useState(false);
  const [cpuBrain, setCpuBrain] = useState('balanced');
  const [cpuBrainBusy, setCpuBrainBusy] = useState(false);
  const cpuFactionRef = useRef<FactionId>('arcane');
  // Opponent info used to decide when both sides have picked factions.
  const opponentRef = useRef<{ faction: FactionId | null; msg: GameMessage | null }>({ faction: null, msg: null });
  const customMapJSONRef = useRef<MapJSON | null>(null);
  const customMapDefRef = useRef<MapDefinition | null>(null);

  useEffect(() => {
    TutorialManager.onLobbyOpened();
    // Plan 4 Tutorial 3: if the player came in via the Help carousel
    // / vs-CPU CTA, skip the intro phase and go straight to setup
    // with the CPU opponent already configured. The flag is consumed
    // by launchGame later (waveCount=5 limit).
    const flagHolder = window as unknown as { __tutorialVsCpuQueued?: boolean };
    if (flagHolder.__tutorialVsCpuQueued) {
      // Defer one tick so phase state has mounted.
      setTimeout(() => startVsCpu(), 0);
    }
    return () => {
      // Page-level cleanup. Skip tearing down the manager if we launched
      // into a game — GameScene needs it alive in the registry.
      if (!launchedRef.current) {
        signalingRef.current?.disconnect();
        versusRef.current?.close();
      }
    };
  }, []);

  const createVersus = (): VersusManager => {
    const v = new VersusManager(
      (msg) => handleMessage(msg),
      (state) => {
        if (state === 'connected') {
          setStatus('');
          setPhase('setup');
        }
      },
    );
    versusRef.current = v;
    return v;
  };

  const handleMessage = (msg: GameMessage) => {
    if (msg.type !== 'game_start') return;
    const opponentFaction = msg.faction as FactionId;
    opponentRef.current = { faction: opponentFaction, msg };
    if (!isHostRef.current) {
      // Joiner inherits host's map + difficulty.
      setSelectedMap(msg.map as MapId);
      setSelectedDifficulty(msg.difficulty as DifficultyLevel);
      if (msg.customMapJSON) {
        customMapJSONRef.current = msg.customMapJSON as MapJSON;
        customMapDefRef.current = MapStorage.mapJSONToDefinition(msg.customMapJSON as MapJSON);
      }
    }
    if (myFactionRef.current) launchGame();
  };

  // Mirror state into refs for the message callback. React hooks have
  // stale-closure problems with async callbacks; refs sidestep that.
  const isHostRef = useRef(false);
  useEffect(() => { isHostRef.current = isHost; }, [isHost]);
  const myFactionRef = useRef<FactionId | null>(null);
  useEffect(() => { myFactionRef.current = myFaction; }, [myFaction]);

  // ===================== CPU opponent flow =====================
  // No networking: spin up a VersusManager in "simulated peer" mode
  // and jump straight to setup. The player picks map/difficulty/
  // faction; GameScene later creates the CPU's BotAI and pre-assigns
  // a random faction for the opponent's side.
  const startVsCpu = () => {
    setIsHost(true);
    isHostRef.current = true;
    const versus = createVersus();
    // Pre-pick a CPU faction. Must be a non-random faction — the
    // brain can't reason about a pool that rotates every wave.
    const pool = FACTION_ORDER.filter(f => f !== 'random');
    const cpuFac = pool[Math.floor(Math.random() * pool.length)] as FactionId;
    cpuFactionRef.current = cpuFac;
    setCpuMode(true);
    setCpuBrain('balanced');
    versus.startCpuOpponent('balanced', cpuFac);
    // Mark the opponent as "already picked" so launchGame fires
    // as soon as the human picks their own faction.
    opponentRef.current = { faction: cpuFac, msg: null };
    setPhase('setup');
    setStatus(`CPU opponent: ${FACTIONS[cpuFac].name}. Pick map + your faction!`);
  };

  /** Switch the CPU opponent's brain. RL brains (`rl-<faction>`)
   *  fetch their policy weights from /rl-policies/ and lock the CPU
   *  faction to the policy's roster; heuristic specialists lock to
   *  their own faction too. */
  const pickCpuBrain = async (brainId: string) => {
    const versus = versusRef.current;
    if (!versus) return;
    setCpuBrain(brainId);
    if (SPECIALIST_BRAINS[brainId]) {
      const faction = SPECIALIST_BRAINS[brainId];
      cpuFactionRef.current = faction;
      versus.startCpuOpponent(brainId, faction);
      opponentRef.current = { faction, msg: null };
      setStatus(`CPU opponent: ${FACTIONS[faction].name} (${brainId}).`);
      return;
    }
    if (!brainId.startsWith('rl-')) {
      versus.startCpuOpponent(brainId, cpuFactionRef.current);
      setStatus(`CPU opponent: ${FACTIONS[cpuFactionRef.current].name} (${brainId}).`);
      return;
    }
    const faction = brainId.slice(3) as FactionId;
    // Not ready until the policy has loaded: otherwise picking a faction
    // meanwhile would start the match with the previous (default) brain.
    // The effect below launches once loading ends.
    opponentRef.current = { faction: null, msg: null };
    setCpuBrainBusy(true);
    setStatus(`Loading RL policy: ${faction}…`);
    const policy = await fetchRLPolicy(faction);
    // Preload the imitation placement scorer too — the policy was
    // trained with it, so the CPU should place cells the same way.
    await loadScorerModel(faction);
    setCpuBrainBusy(false);
    if (!policy) {
      // Back to the default opponent, and let the player choose again.
      setCpuBrain('balanced');
      versus.startCpuOpponent('balanced', cpuFactionRef.current);
      opponentRef.current = { faction: cpuFactionRef.current, msg: null };
      setMyFaction(null);
      myFactionRef.current = null;
      setStatus(`Could not load RL policy for ${faction} (expected ${RL_POLICY_BASE}/policy-${faction}-multimap.json). CPU opponent: Balanced.`);
      return;
    }
    cpuFactionRef.current = faction;
    versus.startCpuOpponent(brainId, faction, policy);
    opponentRef.current = { faction, msg: null };
    setStatus(`CPU opponent: RL ${FACTIONS[faction].name} — policy loaded.`);
  };

  // ===================== Host flow =====================
  const startHost = async () => {
    setIsHost(true);
    const versus = createVersus();
    if (useManual) {
      setPhase('host');
      try {
        setStatus('Creating offer...');
        const offer = await versus.host();
        await navigator.clipboard.writeText(offer);
        setStatus('Offer copied to clipboard! Send to opponent, then click PASTE ANSWER.');
      } catch (e) {
        setStatus('Failed: ' + (e as Error).message);
      }
      return;
    }

    setPhase('host');
    const signaling = new SignalingClient();
    signalingRef.current = signaling;
    setStatus('Creating room...');
    try {
      const room = await signaling.createRoom('versus');
      setRoomCode(room.code);
      setStatus('Waiting for opponent to join...');
      signaling.connectSignaling();
      signaling.onPlayerJoined = async () => {
        setStatus('Opponent joined! Connecting...');
        try { await versus.hostViaSignaling(signaling); }
        catch (e) { setStatus('Connection failed: ' + (e as Error).message); }
      };
    } catch (e) {
      setStatus('Server error: ' + (e as Error).message);
    }
  };

  const pasteAnswer = async () => {
    if (!versusRef.current) return;
    try {
      const answer = await navigator.clipboard.readText();
      if (!answer || answer.length < 50) { setStatus('Invalid code.'); return; }
      setStatus('Connecting...');
      await versusRef.current.acceptAnswer(answer);
    } catch (e) { setStatus('Error: ' + (e as Error).message); }
  };

  // ===================== Join flow =====================
  const startJoin = async () => {
    setIsHost(false);
    const versus = createVersus();
    if (useManual) {
      setPhase('join');
      setStatus("Paste the host's offer code and click PASTE OFFER.");
      return;
    }
    setPhase('join');
    signalingRef.current = new SignalingClient();
    setStatus('Enter the room code:');
  };

  const joinWithCode = async () => {
    const code = codeInput.trim().toUpperCase();
    if (!code || code.length !== 4) { setStatus('Enter a 4-letter room code'); return; }
    if (!signalingRef.current || !versusRef.current) return;
    setStatus(`Joining room ${code}...`);
    try {
      await signalingRef.current.joinRoom(code);
      signalingRef.current.connectSignaling();
      setStatus('Connected! Establishing P2P...');
      await versusRef.current.joinViaSignaling(signalingRef.current);
    } catch (e) { setStatus('Failed: ' + (e as Error).message); }
  };

  const pasteOffer = async () => {
    if (!versusRef.current) return;
    try {
      const offer = await navigator.clipboard.readText();
      if (!offer || offer.length < 50) { setStatus('Invalid code.'); return; }
      setStatus('Creating answer...');
      const answer = await versusRef.current.join(offer);
      await navigator.clipboard.writeText(answer);
      setStatus('Answer copied! Send to host. Waiting...');
    } catch (e) { setStatus('Failed: ' + (e as Error).message); }
  };

  // ===================== Setup & launch =====================
  const pickFaction = (fid: FactionId) => {
    if (!versusRef.current) return;
    setMyFaction(fid);
    myFactionRef.current = fid;
    setStatus(`You picked ${FACTIONS[fid].name}! Waiting for opponent...`);
    const startMsg: GameMessage = {
      type: 'game_start',
      faction: fid,
      matchMode: 'standard',
      map: selectedMap,
      difficulty: selectedDifficulty,
      seed: versusRef.current.sharedSeed,
    };
    if (selectedMap === 'custom' && customMapJSONRef.current) {
      startMsg.customMapJSON = customMapJSONRef.current;
    }
    versusRef.current.send(startMsg);
    if (opponentRef.current.faction) launchGame();
  };

  // The player picked a faction while the CPU's policy was loading: start
  // now. An effect, so the launch sees the current map and difficulty.
  useEffect(() => {
    if (!cpuBrainBusy && cpuMode && myFactionRef.current && opponentRef.current.faction && !launchedRef.current) {
      launchGame();
    }
  }, [cpuBrainBusy]);

  const launchGame = () => {
    const fid = myFactionRef.current;
    const versus = versusRef.current;
    if (!fid || !versus) return;
    launchedRef.current = true;
    Analytics.multiplayerStart('versus', 2);
    const game = UIBridge.getGame();
    if (game) game.registry.set('versus', versus);
    // Plan 4 Tutorial 3: when launched from the Help carousel /
    // tutorial CTA, restrict the game to 5 waves so the lesson is
    // bounded AND queue the in-game coach marks now (the 10s TTL
    // on pendingAfterMatchLoad would have expired if we'd set it
    // back at the menu-tap moment).
    const flagHolder = window as unknown as { __tutorialVsCpuQueued?: boolean };
    const isVsCpuTutorial = !!flagHolder.__tutorialVsCpuQueued;
    if (isVsCpuTutorial) {
      flagHolder.__tutorialVsCpuQueued = false;
      TutorialManager.queueInGameTrack('tutorial_vs_cpu');
    }
    UIBridge.startScene('DraftScene', {
      mode: 'standard',
      faction: fid,
      map: selectedMap,
      difficulty: selectedDifficulty,
      customMapDef: customMapDefRef.current ?? undefined,
      ...(isVsCpuTutorial ? { waveCount: 5 } : {}),
    });
  };

  const back = () => {
    // Any in-flight managers/signaling get torn down by the unmount
    // cleanup. launchedRef stays false here, so close() will fire.
    UIBridge.show('menu');
  };

  // ===================== Render =====================
  return (
    <>
      <Header title="VERSUS LOBBY" back={back} />
      <div class="ui-section" style={{ textAlign: 'center', maxWidth: 640, margin: '0 auto' }}>
        {status && (
          <div style={{ color: 'var(--gold)', fontFamily: 'monospace', marginBottom: 16, minHeight: 18, whiteSpace: 'pre-line' }}>
            {status}
          </div>
        )}

        {phase === 'intro' && (
          <IntroPhase onHost={startHost} onJoin={startJoin} onVsCpu={startVsCpu} useManual={useManual} setUseManual={setUseManual} />
        )}

        {phase === 'host' && (
          <HostPhase useManual={useManual} roomCode={roomCode} onPasteAnswer={pasteAnswer} />
        )}

        {phase === 'join' && (
          <JoinPhase
            useManual={useManual}
            codeInput={codeInput}
            setCodeInput={setCodeInput}
            onConnect={joinWithCode}
            onPasteOffer={pasteOffer}
          />
        )}

        {phase === 'setup' && (
          <SetupPhase
            isHost={isHost}
            selectedMap={selectedMap}
            setSelectedMap={setSelectedMap}
            selectedDifficulty={selectedDifficulty}
            setSelectedDifficulty={setSelectedDifficulty}
            myFaction={myFaction}
            onPickFaction={pickFaction}
            cpu={cpuMode ? { brain: cpuBrain, busy: cpuBrainBusy, onPick: pickCpuBrain } : null}
          />
        )}
      </div>
    </>
  );
}

// ─── Phase sub-components ──────────────────────────────────────────

function IntroPhase({ onHost, onJoin, onVsCpu, useManual, setUseManual }: {
  onHost: () => void; onJoin: () => void; onVsCpu: () => void; useManual: boolean; setUseManual: (b: boolean) => void;
}) {
  return (
    <div>
      <div style={{ display: 'flex', gap: 24, justifyContent: 'center', marginTop: 24, flexWrap: 'wrap' }}>
        <button class="btn btn-green" style={{ padding: '12px 24px', fontSize: 16 }} onClick={onHost}>HOST GAME</button>
        <button class="btn btn-primary" style={{ padding: '12px 24px', fontSize: 16 }} onClick={onJoin}>JOIN GAME</button>
        <button class="btn btn-gold" style={{ padding: '12px 24px', fontSize: 16 }} onClick={onVsCpu}>VS CPU</button>
      </div>
      <div style={{ marginTop: 24 }}>
        <label style={{ cursor: 'pointer', color: 'var(--text-muted)', fontSize: 12 }}>
          <input type="checkbox" checked={useManual} onChange={e => setUseManual((e.currentTarget as HTMLInputElement).checked)} style={{ marginRight: 6 }} />
          Manual Connect (advanced — clipboard-based offer/answer)
        </label>
      </div>
    </div>
  );
}

function HostPhase({ useManual, roomCode, onPasteAnswer }: {
  useManual: boolean; roomCode: string | null; onPasteAnswer: () => void;
}) {
  if (useManual) {
    return (
      <div>
        <button class="btn btn-gold" style={{ padding: '12px 24px', fontSize: 14 }} onClick={onPasteAnswer}>PASTE ANSWER</button>
      </div>
    );
  }
  return (
    <div>
      <div style={{ color: 'var(--text-muted)', fontSize: 12, marginBottom: 8 }}>Share this room code:</div>
      <div style={{ fontFamily: 'monospace', fontSize: 48, color: '#44ff44', letterSpacing: 4 }}>
        {roomCode ?? '....'}
      </div>
    </div>
  );
}

function JoinPhase({ useManual, codeInput, setCodeInput, onConnect, onPasteOffer }: {
  useManual: boolean; codeInput: string; setCodeInput: (s: string) => void; onConnect: () => void; onPasteOffer: () => void;
}) {
  if (useManual) {
    return (
      <div>
        <button class="btn btn-primary" style={{ padding: '12px 24px', fontSize: 14 }} onClick={onPasteOffer}>PASTE OFFER</button>
      </div>
    );
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 16 }}>
      <input
        value={codeInput}
        onInput={e => setCodeInput((e.currentTarget as HTMLInputElement).value.toUpperCase())}
        onKeyDown={e => { if (e.key === 'Enter') onConnect(); }}
        placeholder="ABCD"
        maxLength={4}
        autoFocus
        style={{
          fontFamily: 'monospace', fontSize: 24, textAlign: 'center',
          letterSpacing: 8, textTransform: 'uppercase',
          background: '#111', color: '#fff', border: '2px solid #4488ff',
          padding: '8px 16px', width: 160, outline: 'none',
        }}
      />
      <button class="btn btn-primary" style={{ padding: '8px 20px' }} onClick={onConnect}>CONNECT</button>
    </div>
  );
}

function SetupPhase({ isHost, selectedMap, setSelectedMap, selectedDifficulty, setSelectedDifficulty, myFaction, onPickFaction, cpu }: {
  isHost: boolean;
  selectedMap: MapId; setSelectedMap: (m: MapId) => void;
  selectedDifficulty: DifficultyLevel; setSelectedDifficulty: (d: DifficultyLevel) => void;
  myFaction: FactionId | null;
  onPickFaction: (fid: FactionId) => void;
  cpu?: { brain: string; busy: boolean; onPick: (id: string) => void } | null;
}) {
  const diffs: DifficultyLevel[] = useMemo(() => ['easy', 'normal', 'hard', 'insane'], []);
  return (
    <div>
      <div style={{ fontSize: 20, color: '#fff', fontFamily: 'monospace', marginBottom: 8 }}>GAME SETUP</div>
      <div style={{ color: '#44ff44', fontSize: 12, marginBottom: 16 }}>Connected! Choose settings and faction.</div>

      {isHost ? (
        <>
          <div class="ui-section-title" style={{ marginTop: 8 }}>Map</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, justifyContent: 'center' }}>
            {MAP_ORDER.filter(m => m !== 'custom').map(mid => (
              <button key={mid}
                class={`btn ${selectedMap === mid ? 'btn-gold' : ''}`}
                onClick={() => setSelectedMap(mid)}>
                {MAPS[mid]?.name ?? mid}
              </button>
            ))}
          </div>

          <div class="ui-section-title" style={{ marginTop: 16 }}>Difficulty</div>
          <div style={{ display: 'flex', gap: 8, justifyContent: 'center' }}>
            {diffs.map(d => (
              <button key={d}
                class={`btn ${selectedDifficulty === d ? 'btn-gold' : ''}`}
                style={{ color: DIFF_COLOR[d] }}
                onClick={() => setSelectedDifficulty(d)}>
                {d.charAt(0).toUpperCase() + d.slice(1)}
              </button>
            ))}
          </div>
        </>
      ) : (
        <div style={{ color: '#666', fontSize: 12, marginBottom: 16 }}>Host is choosing map & difficulty...</div>
      )}

      <div class="ui-section-title" style={{ marginTop: 16 }}>Pick your faction</div>
      <div class="card-grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))' }}>
        {FACTION_ORDER.map(fid => {
          const faction = FACTIONS[fid];
          const isMine = fid === myFaction;
          return (
            <div key={fid}
              class={`card ${isMine ? 'card-selected' : ''}`}
              onClick={() => onPickFaction(fid)}
              style={isMine ? { outline: `2px solid ${hex(faction.primaryColor)}` } : undefined}>
              <div class="card-accent" style={{ background: hex(faction.primaryColor) }} />
              <div class="card-name" style={{ marginTop: 6 }}>{faction.name}</div>
              <div class="text-dim text-xs">{fid === 'random' ? '6 / wave' : `${faction.towerIds.length} towers`}</div>
            </div>
          );
        })}
      </div>

      {cpu && (
        <>
          <div class="ui-section-title" style={{ marginTop: 16 }}>CPU opponent brain</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, justifyContent: 'center' }}>
            {CPU_BRAIN_OPTIONS.map(opt => (
              <button key={opt.id}
                class={`btn ${cpu.brain === opt.id ? 'btn-gold' : ''}`}
                style={opt.rl ? { borderColor: '#6644ff' } : undefined}
                disabled={cpu.busy}
                onClick={() => cpu.onPick(opt.id)}>
                {opt.label}
              </button>
            ))}
          </div>
          <div class="text-dim text-xs" style={{ marginTop: 6 }}>
            RL brains play their trained policy (deterministic argmax). The CPU faction is locked to the policy's roster.
          </div>
        </>
      )}
    </div>
  );
}
