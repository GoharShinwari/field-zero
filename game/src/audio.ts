import { LEGACY_VALLEY } from './districtLayout';
import { CONFIG, PropMaterialKind } from './config';
import { FlightEvent } from './flight';
import { ImpactCue } from './impact';
import type { SpatialCue } from './limitless';
import { CarryAudioEvent } from './physicalCarry';
import { nearestAudibleWater } from './terrain';
import { REGIONS, VALLEY, regionAt } from './worldLayout';

type AmbienceClip = 'stream' | 'falls' | 'rain' | 'woods' | 'thunder';
type SoundPose = { x: number; y: number; z: number };
const AMBIENCE_FILES: Record<AmbienceClip,string> = {
  stream: 'stream.ogg', falls: 'falls.ogg', rain: 'rain-bed.wav', woods: 'woodland.wav', thunder: 'thunder.ogg',
};
interface ValleyLoop {
  filter: BiquadFilterNode;
  gain: GainNode;
  panner?: PannerNode;
  source?: AudioBufferSourceNode;
  lastAudible: number;
}

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private outputGain: GainNode | null = null;
  private ambienceFilter: BiquadFilterNode | null = null;
  private effectsLevel = 1;
  private worldBusGain: GainNode | null = null;
  private worldBusFilter: BiquadFilterNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private muted = false;
  private volume = CONFIG.audio.masterGain;

  private focusHumGain: GainNode | null = null;
  private focusHumActive = false;

  private breezeGain: GainNode | null = null;
  private breezeActive = false;
  private ambienceLevel = .8;
  private waterGain?: GainNode;
  private rainGain?: GainNode;
  private nightGain?: GainNode;
  private readonly samples = new Map<AmbienceClip, AudioBuffer>();
  private readonly requested = new Set<AmbienceClip>();
  private readonly valleyLoops = new Map<Exclude<AmbienceClip,'thunder'>,ValleyLoop>();
  private nextBird = 0;
  private thunderBearing = 0;
  private ambienceUpdateAt = 0;
  private perceptionLevel = 0;
  private flightWind: {
    source: AudioBufferSourceNode; body: BiquadFilterNode; edge: BiquadFilterNode;
    gain: GainNode; pan: StereoPannerNode;
  } | null = null;

  private lastInterfaceAudioMs = -1000;
  private lastBlockedAudio = -1;
  private lastCollisionAudioMs = 0;
  private lastFlightImpactMs = -1000;
  private lastCollapseAudioMs = 0;
  private spatialVoices = 0;
  private spatialLoop?: { oscillators: OscillatorNode[]; air: AudioBufferSourceNode; filter: BiquadFilterNode; gain: GainNode; pan: AudioNode };
  private lastCutAudioMs = -1000;
  private lastStepAudioMs = 0;
  private lastTeleportAudioMs = -1000;
  private lastTeleportCueMs = -1000;
  private activeTeleportVoices = 0;
  private lastSwapAudioMs = -1000;
  private activeSwapVoices = 0;
  private tkHum: { osc: OscillatorNode; sub: OscillatorNode; gain: GainNode; filter: BiquadFilterNode } | null = null;
  private lastTkCueMs = -1000;
  private fireLoop: { source: AudioBufferSourceNode; filter: BiquadFilterNode; gain: GainNode } | null = null;
  private lastFireCueMs = -1000;
  private airLoop: { source: AudioBufferSourceNode; filter: BiquadFilterNode; gain: GainNode } | null = null;
  private lastAirCueMs = -1000;
  private lastEarthCueMs = -1000;
  private waterLoop: { source: AudioBufferSourceNode; filter: BiquadFilterNode; gain: GainNode } | null = null;
  private lastWaterCueMs = -1000;
  private lightningLoop: { source: AudioBufferSourceNode; filter: BiquadFilterNode; gain: GainNode } | null = null;
  private lastLightningCueMs = -1000;
  private activeLightningVoices = 0;
  private lastExplosionAudioMs = -1000;
  private activeExplosionVoices = 0;

  public unlock(): void {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();

      const compressor = this.ctx.createDynamicsCompressor();
      compressor.threshold.setValueAtTime(-15, this.ctx.currentTime);
      compressor.knee.setValueAtTime(10, this.ctx.currentTime);
      compressor.ratio.setValueAtTime(6, this.ctx.currentTime);
      compressor.attack.setValueAtTime(0.002, this.ctx.currentTime);
      compressor.release.setValueAtTime(0.14, this.ctx.currentTime);

      this.outputGain = this.ctx.createGain();
      this.outputGain.gain.value = this.muted ? 0 : this.volume;
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.effectsLevel;
      this.masterGain.connect(this.outputGain).connect(compressor);
      this.ambienceFilter = this.ctx.createBiquadFilter();
      this.ambienceFilter.type = 'lowpass';
      this.ambienceFilter.frequency.value = 18000;
      this.ambienceFilter.connect(this.outputGain);
      compressor.connect(this.ctx.destination);

      this.worldBusFilter = this.ctx.createBiquadFilter();
      this.worldBusFilter.type = 'lowpass';
      this.worldBusFilter.frequency.value = 18000;
      this.worldBusFilter.Q.value = 0.65;
      this.worldBusGain = this.ctx.createGain();
      this.worldBusGain.gain.value = 1.0;
      this.worldBusFilter.connect(this.worldBusGain).connect(this.masterGain);

      this.noiseBuffer = this.createNoiseBuffer(this.ctx, 2.0);
      this.initFocusHum(this.ctx);
      this.initValleyBreeze(this.ctx);
    }

    if (this.ctx && this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
  }

  private createNoiseBuffer(ctx: AudioContext, seconds: number): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * seconds);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let last = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      last = last * 0.25 + white * 0.75;
      data[i] = last;
    }
    return buffer;
  }

  private createPanNode(ctx: AudioContext, pan: number, dest = this.worldBusFilter ?? this.masterGain!): AudioNode {
    if (typeof ctx.createStereoPanner === 'function') {
      const panner = ctx.createStereoPanner();
      panner.pan.value = Math.max(-0.85, Math.min(0.85, pan));
      panner.connect(dest);
      return panner;
    }
    return dest;
  }

  private initFocusHum(ctx: AudioContext): void {
    if (!this.masterGain) return;
    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const osc3 = ctx.createOscillator();
    osc1.type = 'triangle';
    osc2.type = 'sine';
    osc3.type = 'sine';
    osc1.frequency.value = 54;
    osc2.frequency.value = 81.2;
    osc3.frequency.value = 162.5;

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 185;

    const humGain = ctx.createGain();
    humGain.gain.value = 0;

    const g3 = ctx.createGain();
    g3.gain.value = 0.22;

    osc1.connect(filter);
    osc2.connect(filter);
    osc3.connect(g3);
    g3.connect(filter);
    filter.connect(humGain);
    humGain.connect(this.masterGain);

    osc1.start();
    osc2.start();
    osc3.start();
    this.focusHumGain = humGain;
  }

  private initValleyBreeze(ctx: AudioContext): void {
    if (!this.masterGain || !this.noiseBuffer) return;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 340;
    filter.Q.value = 0.7;

    const gain = ctx.createGain();
    gain.gain.value = 0;

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.ambienceFilter ?? this.outputGain!);
    src.start();
    this.breezeGain = gain;
    this.waterGain = this.makeAmbienceLayer(ctx, 'bandpass', 810, .54, .93);
    this.rainGain = this.makeAmbienceLayer(ctx, 'highpass', 1130, .58, 1.14);
    this.nightGain = this.makeAmbienceLayer(ctx, 'bandpass', 2940, 10, 1.24);
  }

  private makeAmbienceLayer(ctx: AudioContext, type: BiquadFilterType, hz: number, q: number, rate: number): GainNode {
    const sound = ctx.createBufferSource();
    sound.buffer = this.noiseBuffer;
    sound.loop = true;
    sound.playbackRate.value = rate;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = hz;
    filter.Q.value = q;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    sound.connect(filter).connect(gain).connect(this.ambienceFilter!);
    sound.start();
    return gain;
  }

  public setEffectsVolume(value: number): void {
    this.effectsLevel = value;
    if (this.ctx && this.masterGain) this.masterGain.gain.setTargetAtTime(value, this.ctx.currentTime, .05);
  }

  public setAmbienceVolume(value: number): void { this.ambienceLevel = value; }

  private requestAmbience(clip: AmbienceClip): void {
    if (!this.ctx || this.requested.has(clip)) return;
    this.requested.add(clip);
    const ctx = this.ctx;
    void fetch('./assets/ambience/' + AMBIENCE_FILES[clip]).then((response) => {
      if (!response.ok) throw new Error('Ambient sample missing');
      return response.arrayBuffer();
    }).then((data) => ctx.decodeAudioData(data)).then((buffer) => {
      this.samples.set(clip,buffer);
    }).catch(() => { /* the procedural bed covers unavailable audio */ });
  }

  private mixValleyLoop(clip: Exclude<AmbienceClip,'thunder'>, level: number,
    filtered: boolean, position?: SoundPose): boolean {
    const ctx = this.ctx!;
    const now = ctx.currentTime;
    if (level > .009) this.requestAmbience(clip);
    const sample = this.samples.get(clip);
    let loop = this.valleyLoops.get(clip);
    if (!sample) return false;
    if (!loop) {
      if (level < .009) return true;
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 14500;
      const gain = ctx.createGain();
      gain.gain.value = 0;
      filter.connect(gain);
      let panner: PannerNode | undefined;
      if (position) {
        panner = ctx.createPanner();
        panner.distanceModel = 'inverse';
        panner.panningModel = 'equalpower';
        panner.refDistance = clip === 'falls' ? 14 : 6;
        panner.rolloffFactor = .66;
        panner.maxDistance = 85;
        panner.positionX.value = position.x;
        panner.positionY.value = position.y;
        panner.positionZ.value = position.z;
        gain.connect(panner).connect(this.ambienceFilter!);
      } else gain.connect(this.ambienceFilter!);
      loop = { filter,gain,panner,lastAudible: now };
      this.valleyLoops.set(clip,loop);
    }
    if (level > .009) {
      loop.lastAudible = now;
      if (!loop.source) {
        const src = ctx.createBufferSource();
        src.buffer = sample;
        src.loop = true;
        src.connect(loop.filter);
        src.start(now, sample.duration * (clip === 'rain' ? .09 : .27));
        src.onended = () => src.disconnect();
        loop.source = src;
      }
    } else if (loop.source && now - loop.lastAudible > 1.2) {
      loop.source.stop();
      loop.source = undefined;
    }
    if (position && loop.panner) {
      loop.panner.positionX.setTargetAtTime(position.x,now,.14);
      loop.panner.positionY.setTargetAtTime(position.y,now,.14);
      loop.panner.positionZ.setTargetAtTime(position.z,now,.14);
    }
    loop.filter.frequency.setTargetAtTime(filtered ? 1450 : 14500,now,.25);
    loop.gain.gain.setTargetAtTime(level,now,.32);
    return true;
  }

  private playDistantThunder(wind: SoundPose, sheltered: boolean): void {
    const ctx = this.ctx!;
    this.requestAmbience('thunder');
    const sample = this.samples.get('thunder');
    const sound = ctx.createBufferSource();
    sound.buffer = sample ?? this.noiseBuffer;
    if (!sound.buffer) return;
    const now = ctx.currentTime;
    sound.playbackRate.value = sample ? .84 : .63;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = sheltered ? 410 : sample ? 1700 : 104;
    const gain = ctx.createGain();
    const volume = this.ambienceLevel * (sheltered ? .22 : .52);
    const azimuth = this.thunderBearing + Math.atan2(wind.z,wind.x);
    this.thunderBearing += 2.39996;
    const pan = this.createPanNode(ctx,Math.cos(azimuth)*.68,this.ambienceFilter!);
    gain.gain.setValueAtTime(sample ? volume : .0001,now);
    if (!sample) {
      gain.gain.exponentialRampToValueAtTime(Math.max(.001,volume),now+.28);
      gain.gain.exponentialRampToValueAtTime(.0001,now+2.65);
    }
    sound.connect(filter).connect(gain).connect(pan);
    sound.onended = () => {
      sound.disconnect();
      filter.disconnect();
      gain.disconnect();
      if (pan instanceof StereoPannerNode) pan.disconnect();
    };
    sound.start(now);
  }

  public updateValley(wind: SoundPose, rain: number, daylight: number, sheltered: boolean,
    listener: SoundPose, forward: SoundPose, thunder: boolean, storm: boolean): void {
    const ctx = this.ctx;
    if (!ctx || !this.worldBusFilter || !this.breezeActive) return;
    const now = ctx.currentTime;
    if (thunder && this.ambienceLevel > .001) this.playDistantThunder(wind,sheltered);
    if (now < this.ambienceUpdateAt) return;
    this.ambienceUpdateAt = now + .10;
    const position = ctx.listener;
    const listenerPose = [listener.x,listener.y,listener.z,forward.x,forward.y,forward.z];
    [position.positionX,position.positionY,position.positionZ,position.forwardX,position.forwardY,position.forwardZ]
      .forEach((parameter,i) => parameter.setTargetAtTime(listenerPose[i],now,.048));
    const source = nearestAudibleWater(listener.x,listener.z);
    const [fallX,fallZ] = REGIONS.falls.center;
    const falls = LEGACY_VALLEY ? Math.max(0,1-Math.hypot(listener.x-fallX,listener.z-fallZ)/65) : 0;
    const stream = Math.max(0,1-source.distance/44);
    const height = Math.max(0,1-Math.max(0,listener.y-4)/38);
    const outdoors = sheltered ? .24 : 1;
    const volume = this.ambienceLevel;
    const region = regionAt(listener.x,listener.z);
    const vegetation = LEGACY_VALLEY ? region === 'woods' ? 1 : region === 'village' ? .09 : .35 :
      Math.hypot(listener.x + 28, listener.z - 6) < 22 ? .41 : .09;
    const windLevel = Math.hypot(wind.x,wind.z);
    if (storm && volume > .001) this.requestAmbience('thunder');
    const hasStream = this.mixValleyLoop('stream',volume*.49*stream*height*outdoors,sheltered,
      { x:source.x,y:VALLEY.waterLevel+.5,z:source.z });
    this.mixValleyLoop('falls',volume*.82*falls*height*outdoors,sheltered,{ x:fallX,y:2.2,z:VALLEY.falls.footZ+2 });
    const hasRain = this.mixValleyLoop('rain',volume*rain*(sheltered ? .23 : .59),sheltered);
    this.mixValleyLoop('woods',volume*vegetation*height*outdoors*(1-rain)*(.29 + daylight*.18),sheltered);
    const gain = (node: GainNode | undefined | null, level: number) => node?.gain.setTargetAtTime(level * volume, now, .31);
    gain(this.breezeGain,(.012 + windLevel*.088 + vegetation*.011)*outdoors);
    gain(this.waterGain,(hasStream ? .006 : .104)*Math.max(stream*.55,falls)*height*outdoors);
    gain(this.rainGain,rain*(hasRain ? .01 : sheltered ? .036 : .089));
    gain(this.nightGain,(1-daylight)*.052*vegetation*(1-rain)*outdoors);
    if (vegetation > .4 && !sheltered && daylight > .5 && rain < .22 && volume > .02 && now > this.nextBird) {
      this.nextBird = now + 12 + Math.random() * 16;
      const voice = ctx.createOscillator();
      const envelope = ctx.createGain();
      voice.frequency.setValueAtTime(1730,now);
      voice.frequency.linearRampToValueAtTime(2420,now+.085);
      voice.frequency.linearRampToValueAtTime(1910,now+.26);
      envelope.gain.setValueAtTime(.0001,now);
      envelope.gain.linearRampToValueAtTime(.011*volume,now+.035);
      envelope.gain.exponentialRampToValueAtTime(.0001,now+.27);
      const pan = this.createPanNode(ctx,Math.random()-.5,this.ambienceFilter!);
      voice.connect(envelope).connect(pan);
      voice.onended = () => {
        voice.disconnect();
        envelope.disconnect();
        if (pan instanceof StereoPannerNode) pan.disconnect();
      };
      voice.start(now);
      voice.stop(now+.29);
    }
  }

  public setPerceptionLevel(level: number): void {
    const clamped = Math.max(0, Math.min(1, level));
    if (Math.abs(clamped - this.perceptionLevel) < 0.005) return;
    this.perceptionLevel = clamped;
    if (!this.ctx || !this.worldBusFilter || !this.worldBusGain) return;
    const now = this.ctx.currentTime;
    const cutoff = 18000 * Math.pow(320 / 18000, clamped);
    this.ambienceFilter?.frequency.setTargetAtTime(cutoff, now, .08);
    this.worldBusFilter.frequency.setTargetAtTime(cutoff, now, 0.06);
    this.worldBusGain.gain.setTargetAtTime(1 - clamped * 0.52, now, 0.06);
  }

  public playPerceptionShift(entering: boolean): void {
    const ctx = this.ctx;
    if (!ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 1.4;
    filter.frequency.setValueAtTime(entering ? 960 : 240, now);
    filter.frequency.exponentialRampToValueAtTime(entering ? 220 : 1120, now + 0.16);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.16, now + 0.025);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.19);
    src.connect(filter).connect(gain).connect(this.masterGain);
    src.start(now, Math.random());
    src.stop(now + 0.21);

    const tone = ctx.createOscillator();
    tone.type = 'sine';
    tone.frequency.setValueAtTime(entering ? 520 : 320, now);
    tone.frequency.exponentialRampToValueAtTime(entering ? 260 : 540, now + 0.14);
    const tGain = ctx.createGain();
    tGain.gain.setValueAtTime(0.001, now);
    tGain.gain.linearRampToValueAtTime(0.045, now + 0.015);
    tGain.gain.exponentialRampToValueAtTime(0.001, now + 0.15);
    tone.connect(tGain).connect(this.masterGain);
    tone.start(now);
    tone.stop(now + 0.16);
  }

  public playSpeedFootstep(surface: PropMaterialKind | 'water' | 'grass', strength: number, wallRun = false): void {
    const ctx = this.ctx;
    if (!ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    const nowMs = performance.now();
    if (nowMs - this.lastStepAudioMs < 55) return;
    this.lastStepAudioMs = nowMs;

    const now = ctx.currentTime;
    const amp = 0.06 + strength * 0.13;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    const isWater = surface === 'water';
    filter.Q.value = isWater ? 0.85 : wallRun ? 1.5 : 1.1;
    const baseFreq = isWater ? 1150 : wallRun ? 720 : surface === 'wood' ? 520 : surface === 'metal' ? 1400 : surface === 'grass' ? 620 : 300;
    filter.frequency.setValueAtTime(baseFreq * (0.9 + Math.random() * 0.2), now);
    filter.frequency.exponentialRampToValueAtTime(isWater ? 520 : 180, now + (isWater ? 0.11 : 0.06));
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(amp, now + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.001, now + (isWater ? 0.13 : 0.075));
    src.connect(filter).connect(gain).connect(this.masterGain);
    src.start(now, Math.random());
    src.stop(now + 0.14);
  }

  public playInterfaceCue(primary: boolean): void {
    if (this.muted || performance.now() - this.lastInterfaceAudioMs < 45) return;
    this.unlock();
    const ctx = this.ctx;
    if (!ctx || !this.masterGain) return;
    this.lastInterfaceAudioMs = performance.now();
    const now = ctx.currentTime;
    const tone = ctx.createOscillator();
    const envelope = ctx.createGain();
    tone.type = 'sine';
    tone.frequency.setValueAtTime(primary ? 395 : 475, now);
    tone.frequency.exponentialRampToValueAtTime(primary ? 590 : 340, now + .075);
    envelope.gain.setValueAtTime(.001, now);
    envelope.gain.linearRampToValueAtTime(primary ? .09 : .038, now + .012);
    envelope.gain.exponentialRampToValueAtTime(.001, now + .098);
    tone.connect(envelope).connect(this.masterGain);
    tone.onended = () => { tone.disconnect(); envelope.disconnect(); };
    tone.start(now);
    tone.stop(now + .102);
  }

  public playGroundLanding(surface: PropMaterialKind | 'grass', strength: number): void {
    this.playSpeedFootstep(surface, strength * .65);
    if (strength >= .42) this.playCollisionImpact(2 + strength * 5, surface === 'grass' ? 'concrete' : surface);
  }

  public playCombatCue(damage: number, impulse: number): void {
    if (this.muted || !this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const thump = this.ctx.createOscillator();
    const envelope = this.ctx.createGain();
    thump.type = 'triangle';
    thump.frequency.setValueAtTime(98 + Math.min(36, impulse * 2), now);
    thump.frequency.exponentialRampToValueAtTime(42, now + .115);
    envelope.gain.setValueAtTime(.001, now);
    envelope.gain.linearRampToValueAtTime(.035 + Math.min(.11, damage * .002), now + .011);
    envelope.gain.exponentialRampToValueAtTime(.001, now + .132);
    thump.connect(envelope).connect(this.masterGain);
    thump.onended = () => { thump.disconnect(); envelope.disconnect(); };
    thump.start(now);
    thump.stop(now + .14);
  }

  public playSpeedBrake(strength: number): void {
    const ctx = this.ctx;
    if (!ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 1.05;
    filter.frequency.setValueAtTime(920, now);
    filter.frequency.exponentialRampToValueAtTime(280, now + 0.22);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.10 + strength * 0.16, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    src.connect(filter).connect(gain).connect(this.masterGain);
    src.start(now, Math.random());
    src.stop(now + 0.25);
  }

  public playCarryAction(event: CarryAudioEvent): void {
    const ctx = this.ctx;
    if (!ctx || !this.masterGain || this.muted) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const wood = event.material === 'wood';
    const metal = event.material === 'metal';

    if (event.kind === 'throw') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(140 + event.strength * 90, now);
      osc.frequency.exponentialRampToValueAtTime(55, now + 0.14);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.14 + event.strength * 0.14, now + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
      osc.connect(gain).connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.17);
      if (this.noiseBuffer) {
        const src = ctx.createBufferSource();
        src.buffer = this.noiseBuffer;
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(380, now);
        bp.frequency.exponentialRampToValueAtTime(1550, now + 0.12);
        const ng = ctx.createGain();
        ng.gain.setValueAtTime(0.001, now);
        ng.gain.linearRampToValueAtTime(0.16 + event.strength * 0.14, now + 0.02);
        ng.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
        src.connect(bp).connect(ng).connect(this.masterGain);
        src.start(now, Math.random());
        src.stop(now + 0.17);
      }
      return;
    }

    if (event.kind === 'blocked') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(185, now);
      osc.frequency.exponentialRampToValueAtTime(98, now + 0.06);
      gain.gain.setValueAtTime(0.09, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.07);
      osc.connect(gain).connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.08);
      return;
    }

    osc.type = wood || metal ? 'triangle' : 'sine';
    const base = event.kind === 'grab' ? (metal ? 320 : wood ? 195 : 135) : (metal ? 460 : wood ? 240 : 155);
    osc.frequency.setValueAtTime(base, now);
    osc.frequency.exponentialRampToValueAtTime(base * 0.45, now + 0.08);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.14 + event.strength * 0.09, now + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.095);
    osc.connect(gain).connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.1);
  }

  public setAmbienceActive(active: boolean): void {
    if (!this.ctx || !this.breezeGain || this.breezeActive === active) return;
    this.breezeActive = active;
    const now = this.ctx.currentTime;
    this.breezeGain.gain.cancelScheduledValues(now);
    const target = active ? (this.focusHumActive ? 0.012 : 0.045) : 0.0;
    this.breezeGain.gain.setTargetAtTime(target, now, 0.22);
    if (!active) {
      for (const layer of [this.waterGain, this.rainGain, this.nightGain]) layer?.gain.setTargetAtTime(0,now,.18);
      for (const loop of this.valleyLoops.values()) {
        loop.gain.gain.setTargetAtTime(0,now,.11);
        loop.source?.stop(now+.36);
        loop.source = undefined;
      }
    }
  }

  public playSpectralCue(kind: 'in' | 'out' | 'embedded' | 'cross', intensity: number): void {
    const ctx = this.ctx;
    if (!ctx || !this.masterGain || this.muted || intensity <= 0) return;
    const now = ctx.currentTime;
    const crossing = kind === 'cross';
    const duration = crossing ? 0.16 : 0.34;
    const base = kind === 'embedded' ? 146 : kind === 'out' ? 393 : 274;
    const bend = kind === 'out' || kind === 'embedded' ? 0.68 : 1.6;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime((crossing ? 0.028 : 0.064) * intensity, now + 0.025);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    gain.connect(this.masterGain);
    for (const ratio of [1, 1.501]) {
      const oscillator = ctx.createOscillator();
      oscillator.type = 'sine';
      oscillator.frequency.setValueAtTime(base * ratio, now);
      oscillator.frequency.exponentialRampToValueAtTime(base * ratio * bend, now + duration);
      oscillator.connect(gain);
      oscillator.start(now);
      oscillator.stop(now + duration);
    }
  }

  public setFlightWind(flow: number, bank = 0): void {
    const ctx = this.ctx;
    if (!ctx || !this.masterGain || !this.noiseBuffer) return;
    const now = ctx.currentTime;
    if (flow <= 0.015 || this.muted) {
      const wind = this.flightWind;
      if (!wind) return;
      this.flightWind = null;
      wind.gain.gain.setTargetAtTime(0, now, 0.04);
      wind.source.stop(now + 0.20);
      wind.source.onended = () => wind.pan.disconnect();
      return;
    }
    if (!this.flightWind) {
      const source = ctx.createBufferSource();
      source.buffer = this.noiseBuffer;
      source.loop = true;
      const body = ctx.createBiquadFilter();
      body.type = 'lowpass';
      body.Q.value = 0.85;
      const edge = ctx.createBiquadFilter();
      edge.type = 'bandpass';
      edge.Q.value = 1.15;
      const gain = ctx.createGain();
      gain.gain.value = 0;
      const pan = ctx.createStereoPanner();
      source.connect(body).connect(gain);
      source.connect(edge).connect(gain);
      gain.connect(pan).connect(this.masterGain);
      source.start(now, Math.random());
      this.flightWind = { source, body, edge, gain, pan };
    }
    const { body, edge, gain, pan } = this.flightWind;
    body.frequency.setTargetAtTime(95 + flow * 380, now, 0.09);
    edge.frequency.setTargetAtTime(440 + flow * 1680, now, 0.08);
    gain.gain.setTargetAtTime(Math.pow(flow, 1.3) * 0.47, now, 0.095);
    pan.pan.setTargetAtTime(Math.max(-0.32, Math.min(0.32, bank)), now, 0.09);
  }

  public playFlightPulse(event: FlightEvent): void {
    const ctx = this.ctx;
    if (!ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    const now = ctx.currentTime;
    const boost = event.kind === 'boost';
    const contact = event.kind === 'landing' || event.kind === 'impact';
    const brake = event.kind === 'brake';
    const tail = boost ? 0.44 : brake ? 0.28 : 0.33;
    const amp = event.strength;
    const air = ctx.createBufferSource();
    air.buffer = this.noiseBuffer;
    const band = ctx.createBiquadFilter();
    band.type = 'bandpass';
    band.Q.value = 0.72;
    band.frequency.setValueAtTime(boost ? 330 : brake ? 980 : 460, now);
    band.frequency.exponentialRampToValueAtTime(boost ? 1400 : 115, now + tail * 0.78);
    const airGain = ctx.createGain();
    airGain.gain.setValueAtTime(0.001, now);
    airGain.gain.exponentialRampToValueAtTime(0.07 + amp * (boost ? 0.52 : 0.28), now + (boost ? 0.054 : 0.022));
    airGain.gain.exponentialRampToValueAtTime(0.001, now + tail);
    air.connect(band).connect(airGain).connect(this.masterGain);
    air.start(now, Math.random());
    air.stop(now + tail + 0.02);

    const pressure = ctx.createOscillator();
    pressure.type = contact ? 'triangle' : 'sine';
    pressure.frequency.setValueAtTime(boost ? 106 : contact ? 83 : 66, now);
    pressure.frequency.exponentialRampToValueAtTime(33, now + 0.17);
    const pressureGain = ctx.createGain();
    pressureGain.gain.setValueAtTime(0.001, now);
    pressureGain.gain.exponentialRampToValueAtTime(0.035 + amp * (brake ? 0.09 : 0.23), now + 0.016);
    pressureGain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    pressure.connect(pressureGain).connect(this.masterGain);
    pressure.start(now);
    pressure.stop(now + 0.25);
  }

  public playFlightImpact(cue: ImpactCue, pan: number, distance: number): void {
    const ctx = this.ctx;
    if (!ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    const nowMs = performance.now();
    if (nowMs - this.lastFlightImpactMs < 38) return;
    this.lastFlightImpactMs = nowMs;
    const now = ctx.currentTime;
    const broken = cue.outcome === 'fracture';
    const wood = cue.kind === 'wood';
    const metal = cue.kind === 'metal';
    const glass = cue.material === 'glass';
    const level = (0.11 + cue.strength * 0.63) / (1 + distance * 0.10);
    const pitch = 0.87 + Math.random() * 0.24;
    const duration = broken ? (glass ? .23 : metal ? .27 : wood ? .19 : .28) : .15;
    const output = ctx.createGain();
    const spatial = this.createPanNode(ctx, pan);
    output.gain.value = level;
    output.connect(spatial);

    const grit = ctx.createBufferSource();
    grit.buffer = this.noiseBuffer;
    const band = ctx.createBiquadFilter();
    band.type = 'bandpass';
    band.Q.value = glass ? 1.8 : wood ? .88 : metal ? 1.43 : .58;
    const bite = glass ? 5750 : metal ? 2510 : wood ? 1720 : 820;
    band.frequency.setValueAtTime(bite * pitch * (broken ? 1 : 0.67), now);
    band.frequency.exponentialRampToValueAtTime((glass ? 2150 : metal ? 970 : wood ? 360 : 130) * pitch, now + duration);
    const gritGain = ctx.createGain();
    gritGain.gain.setValueAtTime(0.001, now);
    gritGain.gain.exponentialRampToValueAtTime(broken ? 0.67 : 0.39, now + 0.008);
    gritGain.gain.exponentialRampToValueAtTime(0.001, now + duration);
    grit.connect(band).connect(gritGain).connect(output);
    grit.start(now, Math.random());
    grit.stop(now + duration + 0.02);

    const body = ctx.createOscillator();
    body.type = glass || metal || wood ? 'triangle' : 'sine';
    body.frequency.setValueAtTime((glass ? 1580 : metal ? 680 : wood ? 205 : 111) * pitch, now);
    body.frequency.exponentialRampToValueAtTime((glass ? 960 : metal ? 330 : wood ? 72 : 39) * pitch, now + duration);
    const bodyGain = ctx.createGain();
    bodyGain.gain.setValueAtTime(0.001, now);
    bodyGain.gain.exponentialRampToValueAtTime(glass || metal ? .10 : .29, now + .015);
    bodyGain.gain.exponentialRampToValueAtTime(0.001, now + duration);
    body.connect(bodyGain).connect(output);
    body.start(now);
    body.stop(now + duration + 0.03);
    body.onended = () => {
      output.disconnect();
      if (spatial !== this.masterGain) spatial.disconnect();
    };
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public setVolume(vol: number): void {
    this.volume = Math.max(0, Math.min(1, vol));
    if (this.outputGain && this.ctx && !this.muted) {
      this.outputGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.03);
    }
  }

  public setMuted(mute: boolean): void {
    this.muted = mute;
    if (this.outputGain && this.ctx) {
      this.outputGain.gain.setTargetAtTime(
        mute ? 0 : this.volume,
        this.ctx.currentTime,
        0.02
      );
    }
  }

  public toggleMute(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
  }

  public setFocusHum(active: boolean): void {
    if (!this.ctx || !this.focusHumGain || this.focusHumActive === active) return;
    this.focusHumActive = active;
    const now = this.ctx.currentTime;
    this.focusHumGain.gain.cancelScheduledValues(now);
    this.focusHumGain.gain.setTargetAtTime(active ? 0.16 : 0.0, now, active ? 0.05 : 0.04);

    if (this.breezeGain && this.breezeActive) {
      this.breezeGain.gain.cancelScheduledValues(now);
      this.breezeGain.gain.setTargetAtTime(active ? 0.01 : 0.045, now, 0.12);
    }
  }

  public playActivationPulse(): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;

    // Deep sub-bass drop
    const sub = this.ctx.createOscillator();
    const subGain = this.ctx.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(128, now);
    sub.frequency.exponentialRampToValueAtTime(38, now + 0.19);
    subGain.gain.setValueAtTime(0.001, now);
    subGain.gain.linearRampToValueAtTime(0.48, now + 0.012);
    subGain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    sub.connect(subGain);
    subGain.connect(this.masterGain);
    sub.start(now);
    sub.stop(now + 0.25);

    // Subtle crystalline focus harmonic
    const chime = this.ctx.createOscillator();
    const chimeGain = this.ctx.createGain();
    chime.type = 'sine';
    chime.frequency.setValueAtTime(1480, now);
    chime.frequency.exponentialRampToValueAtTime(980, now + 0.14);
    chimeGain.gain.setValueAtTime(0.001, now);
    chimeGain.gain.linearRampToValueAtTime(0.075, now + 0.01);
    chimeGain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
    chime.connect(chimeGain);
    chimeGain.connect(this.masterGain);
    chime.start(now);
    chime.stop(now + 0.17);

    if (this.noiseBuffer) {
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(280, now);
      filter.frequency.exponentialRampToValueAtTime(1200, now + 0.15);
      filter.Q.value = 1.8;
      const nGain = this.ctx.createGain();
      nGain.gain.setValueAtTime(0.001, now);
      nGain.gain.linearRampToValueAtTime(0.2, now + 0.03);
      nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.17);
      src.connect(filter);
      filter.connect(nGain);
      nGain.connect(this.masterGain);
      src.start(now);
      src.stop(now + 0.19);
    }
  }

  public playStrokeTick(index: number): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const osc2 = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc2.type = 'sine';
    const baseFreq = 1220 + index * 165;
    osc.frequency.setValueAtTime(baseFreq, now);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 1.32, now + 0.028);
    osc2.frequency.setValueAtTime(baseFreq * 2.0, now);
    gain.gain.setValueAtTime(0.13, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.045);
    osc.connect(gain);
    osc2.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc2.start(now);
    osc.stop(now + 0.05);
    osc2.stop(now + 0.05);
  }

  public playUndoTick(): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(640, now);
    osc.frequency.exponentialRampToValueAtTime(340, now + 0.045);
    gain.gain.setValueAtTime(0.11, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.05);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.055);
  }

  public playBlocked(): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    if (now - this.lastBlockedAudio < .28) return;
    this.lastBlockedAudio = now;
    for (let i = 0; i < 2; i++) {
      const t = now + i * 0.055;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(210 - i * 35, t);
      gain.gain.setValueAtTime(0.11, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.04);
      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(t);
      osc.stop(t + 0.045);
    }
  }

  public playFocusReleaseRush(): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;

    const sub = this.ctx.createOscillator();
    const subG = this.ctx.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(92, now);
    sub.frequency.exponentialRampToValueAtTime(36, now + 0.16);
    subG.gain.setValueAtTime(0.001, now);
    subG.gain.linearRampToValueAtTime(0.32, now + 0.015);
    subG.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    sub.connect(subG);
    subG.connect(this.masterGain);
    sub.start(now);
    sub.stop(now + 0.19);

    if (this.noiseBuffer) {
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;

      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(320, now);
      filter.frequency.exponentialRampToValueAtTime(2100, now + 0.11);
      filter.Q.value = 1.2;

      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.18, now + 0.025);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);

      src.connect(filter);
      filter.connect(gain);
      gain.connect(this.masterGain);
      src.start(now);
      src.stop(now + 0.16);
    }
  }

  public playReleaseSlash(slashIndex: number, pan = 0): void {
    if (!this.ctx || !this.masterGain || this.muted || !this.noiseBuffer) return;
    const t = this.ctx.currentTime;
    const jitter = 0.95 + Math.random() * 0.1;
    const out = this.createPanNode(this.ctx, pan);

    // Layer 1: Razor-sharp air-splitting whip
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    const startFreq = (3800 + (slashIndex % 4) * 320) * jitter;
    filter.frequency.setValueAtTime(startFreq, t);
    filter.frequency.exponentialRampToValueAtTime(640 * jitter, t + 0.095);
    filter.Q.value = 2.4;

    const nGain = this.ctx.createGain();
    nGain.gain.setValueAtTime(0.001, t);
    nGain.gain.linearRampToValueAtTime(0.38, t + 0.004);
    nGain.gain.exponentialRampToValueAtTime(0.001, t + 0.11);

    src.connect(filter);
    filter.connect(nGain);
    nGain.connect(out);
    src.start(t);
    src.stop(t + 0.12);

    // Layer 2: Blade whistle harmonic (crisp supernatural edge + severing chime)
    const osc = this.ctx.createOscillator();
    const oGain = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime((2480 + slashIndex * 115) * jitter, t);
    osc.frequency.exponentialRampToValueAtTime(340, t + 0.055);

    const oFilter = this.ctx.createBiquadFilter();
    oFilter.type = 'bandpass';
    oFilter.frequency.setValueAtTime(2150, t);
    oFilter.Q.value = 1.9;

    oGain.gain.setValueAtTime(0.17, t);
    oGain.gain.exponentialRampToValueAtTime(0.001, t + 0.062);

    osc.connect(oFilter);
    oFilter.connect(oGain);
    oGain.connect(out);
    osc.start(t);
    osc.stop(t + 0.068);

    // Layer 3: Controlled sub-bass dimensional snap
    const sub = this.ctx.createOscillator();
    const sGain = this.ctx.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(128 * jitter, t);
    sub.frequency.exponentialRampToValueAtTime(36, t + 0.09);
    sGain.gain.setValueAtTime(0.22, t);
    sGain.gain.exponentialRampToValueAtTime(0.001, t + 0.095);
    sub.connect(sGain);
    sGain.connect(out);
    sub.start(t);
    sub.stop(t + 0.10);
  }

  public playCutShear(kind: PropMaterialKind, pan: number, distance: number): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = performance.now();
    if (now - this.lastCutAudioMs < 27) return;
    this.lastCutAudioMs = now;
    const t = this.ctx.currentTime;
    const output = this.ctx.createGain();
    output.gain.value = 1 / (1 + distance * 0.065);
    const panner = this.createPanNode(this.ctx, pan);
    output.connect(panner);
    const jitter = 0.93 + Math.random() * 0.14;

    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    if (kind === 'metal') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(1880 * jitter, t);
      osc.frequency.exponentialRampToValueAtTime(1020 * jitter, t + 0.14);
      gain.gain.setValueAtTime(0.15, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.16);

      // Metallic harmonic ring
      const ring = this.ctx.createOscillator();
      const rg = this.ctx.createGain();
      ring.type = 'sine';
      ring.frequency.setValueAtTime(2940 * jitter, t);
      rg.gain.setValueAtTime(0.07, t);
      rg.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
      ring.connect(rg);
      rg.connect(output);
      ring.start(t);
      ring.stop(t + 0.23);
    } else if (kind === 'wood') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(540 * jitter, t);
      osc.frequency.exponentialRampToValueAtTime(135, t + 0.06);
      gain.gain.setValueAtTime(0.14, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.07);

      if (this.noiseBuffer) {
        const src = this.ctx.createBufferSource();
        src.buffer = this.noiseBuffer;
        const bp = this.ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(1650 * jitter, t);
        bp.Q.value = 1.9;
        const ng = this.ctx.createGain();
        ng.gain.setValueAtTime(0.14, t);
        ng.gain.exponentialRampToValueAtTime(0.001, t + 0.05);
        src.connect(bp);
        bp.connect(ng);
        ng.connect(output);
        src.start(t);
        src.stop(t + 0.055);
      }
    } else {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(250 * jitter, t);
      osc.frequency.exponentialRampToValueAtTime(58, t + 0.09);
      gain.gain.setValueAtTime(0.21, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.1);

      if (this.noiseBuffer) {
        const src = this.ctx.createBufferSource();
        src.buffer = this.noiseBuffer;
        const bp = this.ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(1020 * jitter, t);
        bp.Q.value = 1.4;
        const ng = this.ctx.createGain();
        ng.gain.setValueAtTime(0.16, t);
        ng.gain.exponentialRampToValueAtTime(0.001, t + 0.08);
        src.connect(bp);
        bp.connect(ng);
        ng.connect(output);
        src.start(t);
        src.stop(t + 0.085);
      }
    }

    osc.connect(gain);
    gain.connect(output);
    osc.start(t);
    osc.stop(t + 0.17);
    window.setTimeout(() => {
      output.disconnect();
      if (panner !== this.masterGain) panner.disconnect();
    }, 260);
  }

  public playStructuralCollapse(): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const nowMs = performance.now();
    if (nowMs - this.lastCollapseAudioMs < 240) return;
    this.lastCollapseAudioMs = nowMs;

    const t = this.ctx.currentTime;
    const sub = this.ctx.createOscillator();
    const sGain = this.ctx.createGain();
    sub.type = 'triangle';
    sub.frequency.setValueAtTime(98, t);
    sub.frequency.exponentialRampToValueAtTime(34, t + 0.42);
    sGain.gain.setValueAtTime(0.001, t);
    sGain.gain.linearRampToValueAtTime(0.3, t + 0.03);
    sGain.gain.exponentialRampToValueAtTime(0.001, t + 0.45);
    sub.connect(sGain);
    sGain.connect(this.masterGain);
    sub.start(t);
    sub.stop(t + 0.46);

    if (this.noiseBuffer) {
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const lp = this.ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(520, t);
      lp.frequency.exponentialRampToValueAtTime(140, t + 0.42);
      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(0.001, t);
      ng.gain.linearRampToValueAtTime(0.22, t + 0.04);
      ng.gain.exponentialRampToValueAtTime(0.001, t + 0.44);
      src.connect(lp);
      lp.connect(ng);
      ng.connect(this.masterGain);
      src.start(t);
      src.stop(t + 0.46);
    }
  }

  public playCollisionImpact(speed: number, kind: PropMaterialKind, pan = 0, distance = 0): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const nowMs = performance.now();
    if (distance >= 72 || nowMs - this.lastCollisionAudioMs < 48) return;
    this.lastCollisionAudioMs = nowMs;

    const intensity = Math.min(1, Math.max(0.08, (speed - 1.0) / 10)) / (1 + distance * .085);
    const t = this.ctx.currentTime;

    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    if (kind === 'metal') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(540 + Math.random() * 140, t);
      osc.frequency.exponentialRampToValueAtTime(240, t + 0.11);
      gain.gain.setValueAtTime(0.14 * intensity, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
    } else if (kind === 'wood') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(205 + Math.random() * 55, t);
      osc.frequency.exponentialRampToValueAtTime(72, t + 0.075);
      gain.gain.setValueAtTime(0.18 * intensity, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.08);
    } else {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(118 + Math.random() * 26, t);
      osc.frequency.exponentialRampToValueAtTime(42, t + 0.1);
      gain.gain.setValueAtTime(0.24 * intensity, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.11);
    }

    const output = this.createPanNode(this.ctx, pan);
    osc.connect(gain).connect(output);
    osc.onended = () => {
      osc.disconnect();
      gain.disconnect();
      if (output instanceof StereoPannerNode) output.disconnect();
    };
    osc.start(t);
    osc.stop(t + 0.13);
  }

  public playTeleportAimCue(kind: 'enter' | 'valid' | 'invalid' | 'cancel'): void {
    const ctx = this.ctx;
    if (!ctx || !this.masterGain || this.muted) return;
    const nowMs = performance.now();
    if (nowMs - this.lastTeleportCueMs < 85 && kind !== 'enter' && kind !== 'cancel') return;
    this.lastTeleportCueMs = nowMs;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';

    if (kind === 'enter') {
      osc.frequency.setValueAtTime(420, now);
      osc.frequency.exponentialRampToValueAtTime(590, now + 0.055);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.045, now + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.065);
      osc.connect(gain).connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.07);
    } else if (kind === 'valid') {
      osc.frequency.setValueAtTime(640, now);
      osc.frequency.exponentialRampToValueAtTime(760, now + 0.032);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.03, now + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.04);
      osc.connect(gain).connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.045);
    } else if (kind === 'invalid') {
      osc.frequency.setValueAtTime(280, now);
      osc.frequency.exponentialRampToValueAtTime(210, now + 0.036);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.028, now + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.042);
      osc.connect(gain).connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.048);
    } else {
      osc.frequency.setValueAtTime(460, now);
      osc.frequency.exponentialRampToValueAtTime(300, now + 0.045);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.032, now + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.05);
      osc.connect(gain).connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.055);
    }
  }

  public playTeleportFail(): void {
    const ctx = this.ctx;
    if (!ctx || !this.masterGain || this.muted) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(235, now);
    osc.frequency.exponentialRampToValueAtTime(125, now + 0.055);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.095, now + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.065);
    osc.connect(gain).connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.07);
  }

  public playTeleportBlink(
    originPan: number,
    originCamDist: number,
    isAir: boolean,
    distanceMeters: number
  ): void {
    const ctx = this.ctx;
    if (!ctx || !this.masterGain || this.muted) return;
    const nowMs = performance.now();
    if (nowMs - this.lastTeleportAudioMs < 40 || this.activeTeleportVoices >= 4) return;
    this.lastTeleportAudioMs = nowMs;
    this.activeTeleportVoices++;

    const t = ctx.currentTime;
    const distFactor = Math.min(1, distanceMeters / 80);
    const pitchShift = 0.92 + distFactor * 0.16 + (Math.random() - 0.5) * 0.06;

    // 1. Muted spatial intake at departure point (panned toward origin, gently attenuated)
    if (this.noiseBuffer) {
      const originGain = ctx.createGain();
      originGain.gain.value = Math.max(0.22, 1 / (1 + originCamDist * 0.04));
      const panner = this.createPanNode(ctx, originPan);
      originGain.connect(panner);

      const intake = ctx.createBufferSource();
      intake.buffer = this.noiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.Q.value = 1.6;
      bp.frequency.setValueAtTime(860 * pitchShift, t);
      bp.frequency.exponentialRampToValueAtTime(240, t + 0.052);
      const ig = ctx.createGain();
      ig.gain.setValueAtTime(0.001, t);
      ig.gain.linearRampToValueAtTime(0.15, t + 0.008);
      ig.gain.exponentialRampToValueAtTime(0.001, t + 0.06);
      intake.connect(bp).connect(ig).connect(originGain);
      intake.start(t, Math.random());
      intake.stop(t + 0.068);
      intake.onended = () => {
        originGain.disconnect();
        if (panner !== this.masterGain && panner !== this.worldBusFilter) panner.disconnect();
      };
    }

    // 2. Listener-local arrival fold snap: airy transient + subtle resonant harmonic + tight sub thump
    const arrivalDelay = 0.018;
    const ta = t + arrivalDelay;

    if (this.noiseBuffer) {
      const snap = ctx.createBufferSource();
      snap.buffer = this.noiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.Q.value = 1.15;
      bp.frequency.setValueAtTime((isAir ? 2250 : 1720) * pitchShift, ta);
      bp.frequency.exponentialRampToValueAtTime(isAir ? 680 : 390, ta + 0.11);
      const sg = ctx.createGain();
      sg.gain.setValueAtTime(0.001, ta);
      sg.gain.linearRampToValueAtTime(0.22, ta + 0.006);
      sg.gain.exponentialRampToValueAtTime(0.001, ta + 0.14);
      snap.connect(bp).connect(sg).connect(this.masterGain);
      snap.start(ta, Math.random());
      snap.stop(ta + 0.15);
    }

    const chime = ctx.createOscillator();
    const cg = ctx.createGain();
    chime.type = 'triangle';
    chime.frequency.setValueAtTime((isAir ? 760 : 620) * pitchShift, ta);
    chime.frequency.exponentialRampToValueAtTime((isAir ? 360 : 270) * pitchShift, ta + 0.11);
    cg.gain.setValueAtTime(0.001, ta);
    cg.gain.linearRampToValueAtTime(0.075, ta + 0.007);
    cg.gain.exponentialRampToValueAtTime(0.001, ta + 0.13);
    chime.connect(cg).connect(this.masterGain);
    chime.start(ta);
    chime.stop(ta + 0.14);

    const sub = ctx.createOscillator();
    const subG = ctx.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(isAir ? 112 : 126, ta);
    sub.frequency.exponentialRampToValueAtTime(42, ta + 0.095);
    subG.gain.setValueAtTime(0.001, ta);
    subG.gain.linearRampToValueAtTime(isAir ? 0.13 : 0.21, ta + 0.006);
    subG.gain.exponentialRampToValueAtTime(0.001, ta + 0.11);
    sub.connect(subG).connect(this.masterGain);
    sub.start(ta);
    sub.stop(ta + 0.12);

    sub.onended = () => {
      this.activeTeleportVoices = Math.max(0, this.activeTeleportVoices - 1);
    };
  }

  public playSwapUiCue(kind: 'lock' | 'clear' | 'fail'): void {
    const ctx = this.ctx;
    if (!ctx || !this.masterGain || this.muted) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    if (kind === 'lock') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(560, now);
      osc.frequency.exponentialRampToValueAtTime(790, now + 0.045);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.055, now + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.065);
      osc.connect(gain).connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.07);
    } else if (kind === 'clear') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(440, now);
      osc.frequency.exponentialRampToValueAtTime(285, now + 0.045);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.036, now + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.055);
      osc.connect(gain).connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.06);
    } else {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(195, now);
      osc.frequency.exponentialRampToValueAtTime(115, now + 0.05);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.085, now + 0.005);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.06);
      osc.connect(gain).connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.065);
    }
  }

  public playSwapExchange(args: {
    isRemote: boolean;
    panA: number;
    distA: number;
    panB: number;
    distB: number;
  }): void {
    const ctx = this.ctx;
    if (!ctx || !this.masterGain || this.muted) return;
    const nowMs = performance.now();
    if (nowMs - this.lastSwapAudioMs < 28 || this.activeSwapVoices >= 5) return;
    this.lastSwapAudioMs = nowMs;
    this.activeSwapVoices++;

    const t = ctx.currentTime;
    const pitch = 0.94 + Math.random() * 0.12;
    const casterAmp = args.isRemote ? 0.68 : 1.0;

    // 1. Crisp dry clap / snap transient at caster (two tight micro-impulses)
    if (this.noiseBuffer) {
      for (const offset of [0, 0.013]) {
        const src = ctx.createBufferSource();
        src.buffer = this.noiseBuffer;
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.Q.value = 1.9;
        bp.frequency.setValueAtTime((offset === 0 ? 2250 : 2850) * pitch, t + offset);
        bp.frequency.exponentialRampToValueAtTime(760 * pitch, t + offset + 0.036);
        const ng = ctx.createGain();
        ng.gain.setValueAtTime(0.001, t + offset);
        ng.gain.linearRampToValueAtTime((offset === 0 ? 0.24 : 0.16) * casterAmp, t + offset + 0.003);
        ng.gain.exponentialRampToValueAtTime(0.001, t + offset + 0.042);
        src.connect(bp).connect(ng).connect(this.masterGain);
        src.start(t + offset, Math.random());
        src.stop(t + offset + 0.048);
      }
    }

    // Tight acoustic slap body
    const slap = ctx.createOscillator();
    const sg = ctx.createGain();
    slap.type = 'triangle';
    slap.frequency.setValueAtTime(420 * pitch, t);
    slap.frequency.exponentialRampToValueAtTime(125 * pitch, t + 0.038);
    sg.gain.setValueAtTime(0.001, t);
    sg.gain.linearRampToValueAtTime(0.19 * casterAmp, t + 0.004);
    sg.gain.exponentialRampToValueAtTime(0.001, t + 0.046);
    slap.connect(sg).connect(this.masterGain);
    slap.start(t);
    slap.stop(t + 0.052);

    // 2. Paired spatial fold tails at both endpoints (attenuated and stereo-panned)
    const spawnSlotTail = (pan: number, dist: number, freqStart: number, delay: number) => {
      const atten = Math.max(0.18, 1 / (1 + dist * 0.035));
      const panner = this.createPanNode(ctx, pan);
      const out = ctx.createGain();
      out.gain.value = atten;
      out.connect(panner);

      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freqStart * pitch, t + delay);
      osc.frequency.exponentialRampToValueAtTime(freqStart * 0.54 * pitch, t + delay + 0.095);
      g.gain.setValueAtTime(0.001, t + delay);
      g.gain.linearRampToValueAtTime(0.075, t + delay + 0.006);
      g.gain.exponentialRampToValueAtTime(0.001, t + delay + 0.11);
      osc.connect(g).connect(out);
      osc.start(t + delay);
      osc.stop(t + delay + 0.115);

      if (this.noiseBuffer) {
        const air = ctx.createBufferSource();
        air.buffer = this.noiseBuffer;
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.Q.value = 1.3;
        bp.frequency.setValueAtTime(1180 * pitch, t + delay);
        bp.frequency.exponentialRampToValueAtTime(340, t + delay + 0.085);
        const ag = ctx.createGain();
        ag.gain.setValueAtTime(0.001, t + delay);
        ag.gain.linearRampToValueAtTime(0.11, t + delay + 0.006);
        ag.gain.exponentialRampToValueAtTime(0.001, t + delay + 0.095);
        air.connect(bp).connect(ag).connect(out);
        air.start(t + delay, Math.random());
        air.stop(t + delay + 0.1);
      }

      osc.onended = () => {
        out.disconnect();
        if (panner !== this.masterGain && panner !== this.worldBusFilter) panner.disconnect();
      };
    };

    if (args.isRemote) {
      spawnSlotTail(args.panA, args.distA, 660, 0.008);
      spawnSlotTail(args.panB, args.distB, 740, 0.014);
    } else {
      spawnSlotTail(args.panB, args.distB, 580, 0.006);
      spawnSlotTail(0, 0, 720, 0.018);
    }

    // Subtle low anchor thump
    const sub = ctx.createOscillator();
    const subG = ctx.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(124, t);
    sub.frequency.exponentialRampToValueAtTime(46, t + 0.08);
    subG.gain.setValueAtTime(0.001, t);
    subG.gain.linearRampToValueAtTime(0.15 * casterAmp, t + 0.005);
    subG.gain.exponentialRampToValueAtTime(0.001, t + 0.09);
    sub.connect(subG).connect(this.masterGain);
    sub.start(t);
    sub.stop(t + 0.095);

    sub.onended = () => {
      this.activeSwapVoices = Math.max(0, this.activeSwapVoices - 1);
    };
  }

  public setTelekinesisHum(active: boolean, count: number, massRatio: number, charge: number): void {
    if (!this.ctx || !this.masterGain) return;
    const t = this.ctx.currentTime;
    if (active && !this.tkHum) {
      const osc = this.ctx.createOscillator();
      const sub = this.ctx.createOscillator();
      const filter = this.ctx.createBiquadFilter();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      sub.type = 'sine';
      osc.frequency.value = 112;
      sub.frequency.value = 56;
      filter.type = 'lowpass';
      filter.frequency.value = 260;
      gain.gain.value = 0.0001;
      osc.connect(filter);
      sub.connect(filter);
      filter.connect(gain);
      gain.connect(this.masterGain);
      osc.start(t);
      sub.start(t);
      this.tkHum = { osc, sub, gain, filter };
    }
    if (!this.tkHum) return;
    const targetGain = active ? Math.min(0.085, 0.032 + count * 0.005 + massRatio * 0.018 + charge * 0.032) : 0.0001;
    const targetFreq = 98 + charge * 74 - massRatio * 18;
    this.tkHum.gain.gain.setTargetAtTime(targetGain, t, active ? 0.08 : 0.06);
    this.tkHum.osc.frequency.setTargetAtTime(targetFreq, t, 0.09);
    this.tkHum.sub.frequency.setTargetAtTime(targetFreq * 0.5, t, 0.09);
    this.tkHum.filter.frequency.setTargetAtTime(220 + charge * 420, t, 0.08);
  }

  public playTelekinesisCue(kind: 'lock' | 'add' | 'throw' | 'push' | 'drop' | 'reject' | 'field'): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = performance.now();
    if (kind !== 'throw' && now - this.lastTkCueMs < 45) return;
    this.lastTkCueMs = now;
    const ctx = this.ctx;
    const t = ctx.currentTime;

    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = kind === 'reject' ? 'sawtooth' : 'triangle';

    if (kind === 'lock' || kind === 'add') {
      osc.frequency.setValueAtTime(kind === 'add' ? 360 : 240, t);
      osc.frequency.exponentialRampToValueAtTime(kind === 'add' ? 490 : 390, t + 0.09);
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(0.11, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.13);
      osc.connect(g).connect(this.masterGain);
      osc.start(t);
      osc.stop(t + 0.14);
    } else if (kind === 'throw' || kind === 'push') {
      osc.frequency.setValueAtTime(kind === 'throw' ? 310 : 220, t);
      osc.frequency.exponentialRampToValueAtTime(72, t + 0.14);
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(kind === 'throw' ? 0.18 : 0.13, t + 0.006);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.15);
      osc.connect(g).connect(this.masterGain);
      osc.start(t);
      osc.stop(t + 0.16);
      if (this.noiseBuffer) {
        const n = ctx.createBufferSource();
        n.buffer = this.noiseBuffer;
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(920, t);
        bp.frequency.exponentialRampToValueAtTime(280, t + 0.12);
        const ng = ctx.createGain();
        ng.gain.setValueAtTime(0.001, t);
        ng.gain.linearRampToValueAtTime(0.13, t + 0.008);
        ng.gain.exponentialRampToValueAtTime(0.001, t + 0.13);
        n.connect(bp).connect(ng).connect(this.masterGain);
        n.start(t, Math.random() * 0.3);
        n.stop(t + 0.14);
      }
    } else {
      osc.frequency.setValueAtTime(kind === 'reject' ? 160 : kind === 'field' ? 280 : 220, t);
      osc.frequency.exponentialRampToValueAtTime(kind === 'field' ? 350 : 110, t + 0.08);
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(0.08, t + 0.008);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.095);
      osc.connect(g).connect(this.masterGain);
      osc.start(t);
      osc.stop(t + 0.1);
    }
  }

  public setFireLoop(streamLevel: number, burnLevel: number): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer) return;
    const t = this.ctx.currentTime;
    const level = Math.max(streamLevel * 0.9, burnLevel * 0.35);
    if (level > 0.02 && !this.fireLoop) {
      const source = this.ctx.createBufferSource();
      source.buffer = this.noiseBuffer;
      source.loop = true;
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = 460;
      filter.Q.value = 0.85;
      const gain = this.ctx.createGain();
      gain.gain.value = 0.0001;
      source.connect(filter).connect(gain).connect(this.masterGain);
      source.start(t);
      this.fireLoop = { source, filter, gain };
    }
    if (!this.fireLoop) return;
    this.fireLoop.gain.gain.setTargetAtTime(Math.max(0.0001, level * 0.11), t, 0.08);
    this.fireLoop.filter.frequency.setTargetAtTime(340 + streamLevel * 480 + burnLevel * 180, t, 0.09);
  }

  public playFireCast(kind: 'jab' | 'arc' | 'wave' | 'extinguish' | 'ignite' | 'hiss'): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = performance.now();
    if (now - this.lastFireCueMs < 40) return;
    this.lastFireCueMs = now;
    const ctx = this.ctx;
    const t = ctx.currentTime;

    if (this.noiseBuffer) {
      const n = ctx.createBufferSource();
      n.buffer = this.noiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = kind === 'hiss' || kind === 'extinguish' ? 'highpass' : 'bandpass';
      bp.Q.value = kind === 'wave' ? 0.65 : 1.1;
      const dur = kind === 'wave' ? 0.28 : kind === 'arc' ? 0.22 : 0.15;
      bp.frequency.setValueAtTime(kind === 'hiss' || kind === 'extinguish' ? 1900 : kind === 'jab' ? 920 : 520, t);
      bp.frequency.exponentialRampToValueAtTime(kind === 'hiss' ? 2800 : 210, t + dur);
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.001, t);
      ng.gain.linearRampToValueAtTime(kind === 'wave' ? 0.21 : 0.15, t + 0.014);
      ng.gain.exponentialRampToValueAtTime(0.001, t + dur);
      n.connect(bp).connect(ng).connect(this.masterGain);
      n.start(t, Math.random() * 0.4);
      n.stop(t + dur + 0.02);
    }

    if (kind === 'jab' || kind === 'wave' || kind === 'arc') {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(kind === 'wave' ? 150 : 210, t);
      osc.frequency.exponentialRampToValueAtTime(52, t + (kind === 'wave' ? 0.24 : 0.12));
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(kind === 'wave' ? 0.17 : 0.12, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.25);
      osc.connect(g).connect(this.masterGain);
      osc.start(t);
      osc.stop(t + 0.26);
    }
  }

  public setAirLoop(windLevel: number, vortexLevel: number): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer) return;
    const t = this.ctx.currentTime;
    const level = Math.max(windLevel * 0.85, vortexLevel * 0.95);
    if (level > 0.02 && !this.airLoop) {
      const source = this.ctx.createBufferSource();
      source.buffer = this.noiseBuffer;
      source.loop = true;
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = 620;
      filter.Q.value = 1.6;
      const gain = this.ctx.createGain();
      gain.gain.value = 0.0001;
      source.connect(filter).connect(gain).connect(this.masterGain);
      source.start(t);
      this.airLoop = { source, filter, gain };
    }
    if (!this.airLoop) return;
    this.airLoop.gain.gain.setTargetAtTime(Math.max(0.0001, level * 0.095), t, 0.08);
    this.airLoop.filter.frequency.setTargetAtTime(480 + windLevel * 420 + vortexLevel * 320, t, 0.09);
  }

  public playAirCast(kind: 'gust' | 'vortex' | 'hop'): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = performance.now();
    if (now - this.lastAirCueMs < 40) return;
    this.lastAirCueMs = now;
    const ctx = this.ctx;
    const t = ctx.currentTime;

    if (this.noiseBuffer) {
      const n = ctx.createBufferSource();
      n.buffer = this.noiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.Q.value = kind === 'vortex' ? 1.5 : 1.1;
      const dur = kind === 'vortex' ? 0.3 : 0.17;
      bp.frequency.setValueAtTime(kind === 'hop' ? 1150 : 880, t);
      bp.frequency.exponentialRampToValueAtTime(280, t + dur);
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.001, t);
      ng.gain.linearRampToValueAtTime(0.16, t + 0.012);
      ng.gain.exponentialRampToValueAtTime(0.001, t + dur);
      n.connect(bp).connect(ng).connect(this.masterGain);
      n.start(t, Math.random() * 0.4);
      n.stop(t + dur + 0.02);
    }

    const sub = ctx.createOscillator();
    const g = ctx.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(kind === 'hop' ? 175 : 135, t);
    sub.frequency.exponentialRampToValueAtTime(48, t + 0.14);
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(0.14, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.15);
    sub.connect(g).connect(this.masterGain);
    sub.start(t);
    sub.stop(t + 0.16);
  }

  public playEarthCast(kind: 'shot' | 'lift' | 'launch' | 'wall' | 'ridge' | 'crater' | 'tap' | 'reject'): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = performance.now();
    if (now - this.lastEarthCueMs < 40) return;
    this.lastEarthCueMs = now;
    const ctx = this.ctx;
    const t = ctx.currentTime;

    const heavy = kind === 'wall' || kind === 'ridge' || kind === 'crater';
    const dur = heavy ? 0.34 : kind === 'tap' || kind === 'reject' ? 0.09 : 0.19;

    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = kind === 'reject' ? 'sawtooth' : 'triangle';
    osc.frequency.setValueAtTime(heavy ? 95 : kind === 'launch' ? 140 : 120, t);
    osc.frequency.exponentialRampToValueAtTime(heavy ? 32 : 42, t + dur);
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(heavy ? 0.24 : 0.15, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    osc.connect(g).connect(this.masterGain);
    osc.start(t);
    osc.stop(t + dur + 0.02);

    if (this.noiseBuffer && kind !== 'tap' && kind !== 'reject') {
      const n = ctx.createBufferSource();
      n.buffer = this.noiseBuffer;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(heavy ? 520 : 880, t);
      lp.frequency.exponentialRampToValueAtTime(160, t + dur);
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.001, t);
      ng.gain.linearRampToValueAtTime(heavy ? 0.22 : 0.14, t + 0.014);
      ng.gain.exponentialRampToValueAtTime(0.001, t + dur);
      n.connect(lp).connect(ng).connect(this.masterGain);
      n.start(t, Math.random() * 0.4);
      n.stop(t + dur + 0.02);
    }
  }

  public setWaterLoop(drawLevel: number, flowLevel: number): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer) return;
    const t = this.ctx.currentTime;
    const level = this.muted ? 0 : Math.min(1, drawLevel * 0.5 + flowLevel * 0.85);
    if (level > 0.02 && !this.waterLoop) {
      const source = this.ctx.createBufferSource();
      source.buffer = this.noiseBuffer;
      source.loop = true;
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = 540;
      filter.Q.value = 1.4;
      const gain = this.ctx.createGain();
      gain.gain.value = 0.0001;
      source.connect(filter).connect(gain).connect(this.masterGain);
      source.start(t);
      this.waterLoop = { source, filter, gain };
    }
    if (!this.waterLoop) return;
    this.waterLoop.gain.gain.setTargetAtTime(Math.max(0.0001, level * 0.09), t, 0.08);
    this.waterLoop.filter.frequency.setTargetAtTime(420 + drawLevel * 380 + flowLevel * 520, t, 0.08);
  }

  public playWaterCast(kind: 'draw' | 'whip' | 'wave' | 'freeze' | 'thaw' | 'splash'): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = performance.now();
    if (now - this.lastWaterCueMs < 40) return;
    this.lastWaterCueMs = now;
    const ctx = this.ctx;
    const t = ctx.currentTime;

    if (kind === 'freeze' || kind === 'thaw') {
      const chime = ctx.createOscillator();
      const cg = ctx.createGain();
      chime.type = kind === 'freeze' ? 'triangle' : 'sine';
      chime.frequency.setValueAtTime(kind === 'freeze' ? 980 : 620, t);
      chime.frequency.exponentialRampToValueAtTime(kind === 'freeze' ? 1680 : 340, t + 0.14);
      cg.gain.setValueAtTime(0.001, t);
      cg.gain.linearRampToValueAtTime(0.14, t + 0.01);
      cg.gain.exponentialRampToValueAtTime(0.001, t + 0.17);
      chime.connect(cg).connect(this.masterGain);
      chime.start(t);
      chime.stop(t + 0.18);
    }

    if (this.noiseBuffer) {
      const n = ctx.createBufferSource();
      n.buffer = this.noiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.Q.value = kind === 'whip' ? 1.8 : 1.05;
      const dur = kind === 'wave' ? 0.36 : kind === 'whip' ? 0.14 : 0.22;
      bp.frequency.setValueAtTime(kind === 'whip' ? 1320 : kind === 'wave' ? 520 : 840, t);
      bp.frequency.exponentialRampToValueAtTime(kind === 'wave' ? 240 : 380, t + dur);
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.001, t);
      ng.gain.linearRampToValueAtTime(kind === 'wave' ? 0.21 : 0.15, t + 0.012);
      ng.gain.exponentialRampToValueAtTime(0.001, t + dur);
      n.connect(bp).connect(ng).connect(this.masterGain);
      n.start(t, Math.random() * 0.4);
      n.stop(t + dur + 0.02);
    }
  }

  public playPortalCue(kind: 'open' | 'close' | 'cross', distance = 0, pan = 0, slot?: 'A' | 'B'): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const atten = Math.max(0.22, 1 / (1 + distance * 0.045));
    const dest = this.createPanNode(ctx, pan);
    const pitchBias = slot === 'A' ? 0.92 : slot === 'B' ? 1.1 : 1.0;

    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = kind === 'close' ? 'sine' : 'triangle';

    if (kind === 'open') {
      osc.frequency.setValueAtTime(225 * pitchBias, t);
      osc.frequency.exponentialRampToValueAtTime(530 * pitchBias, t + 0.16);
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(0.14 * atten, t + 0.014);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.22);

      // Subtle harmonic shimmer
      const harm = ctx.createOscillator();
      const hg = ctx.createGain();
      harm.type = 'sine';
      harm.frequency.setValueAtTime(660 * pitchBias, t);
      harm.frequency.exponentialRampToValueAtTime(980 * pitchBias, t + 0.18);
      hg.gain.setValueAtTime(0.001, t);
      hg.gain.linearRampToValueAtTime(0.05 * atten, t + 0.02);
      hg.gain.exponentialRampToValueAtTime(0.001, t + 0.21);
      harm.connect(hg).connect(dest);
      harm.start(t);
      harm.stop(t + 0.22);
    } else if (kind === 'close') {
      osc.frequency.setValueAtTime(460 * pitchBias, t);
      osc.frequency.exponentialRampToValueAtTime(95, t + 0.15);
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(0.13 * atten, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.17);
    } else {
      osc.frequency.setValueAtTime(640, t);
      osc.frequency.exponentialRampToValueAtTime(240, t + 0.11);
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(0.16 * atten, t + 0.008);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.13);
    }
    osc.connect(g).connect(dest);
    osc.start(t);
    osc.stop(t + 0.23);
    osc.onended = () => {
      if (dest instanceof StereoPannerNode) dest.disconnect();
    };

    if (this.noiseBuffer) {
      const n = ctx.createBufferSource();
      n.buffer = this.noiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.Q.value = kind === 'open' ? 2.2 : 1.4;
      bp.frequency.setValueAtTime(kind === 'cross' ? 1620 : kind === 'open' ? 1200 : 920, t);
      bp.frequency.exponentialRampToValueAtTime(kind === 'close' ? 220 : 480, t + 0.14);
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.001, t);
      ng.gain.linearRampToValueAtTime(0.11 * atten, t + 0.01);
      ng.gain.exponentialRampToValueAtTime(0.001, t + 0.15);
      n.connect(bp).connect(ng).connect(dest);
      n.start(t, Math.random() * 0.4);
      n.stop(t + 0.16);
    }
  }

  public playSizeCue(kind: 'grow' | 'shrink' | 'restore' | 'blocked', scale = 1): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = performance.now();
    if ((kind === 'grow' || kind === 'shrink') && now - this.lastTeleportCueMs < 95) return;
    this.lastTeleportCueMs = now;
    const ctx = this.ctx;
    const t = ctx.currentTime;

    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = kind === 'blocked' ? 'sawtooth' : 'sine';
    const baseHz = Math.max(95, Math.min(820, 310 / Math.pow(Math.max(0.2, scale), 0.5)));

    if (kind === 'grow') {
      osc.frequency.setValueAtTime(baseHz * 0.85, t);
      osc.frequency.exponentialRampToValueAtTime(baseHz * 1.15, t + 0.08);
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(0.065, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.09);
    } else if (kind === 'shrink') {
      osc.frequency.setValueAtTime(baseHz * 1.15, t);
      osc.frequency.exponentialRampToValueAtTime(baseHz * 0.85, t + 0.08);
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(0.06, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.09);
    } else if (kind === 'restore') {
      osc.frequency.setValueAtTime(240, t);
      osc.frequency.exponentialRampToValueAtTime(360, t + 0.11);
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(0.11, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.13);
    } else {
      osc.frequency.setValueAtTime(175, t);
      osc.frequency.exponentialRampToValueAtTime(118, t + 0.09);
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(0.08, t + 0.008);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.1);
    }
    osc.connect(g).connect(this.masterGain);
    osc.start(t);
    osc.stop(t + 0.14);
  }

  public playRestorationCue(kind: 'stop' | 'resume' | 'rewind' | 'repair' | 'blocked' | 'crumble' | 'form' | 'brace'): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const notes = {
      stop: [480, 108, 0.22],
      resume: [290, 640, 0.12],
      rewind: [340, 170, 0.30],
      repair: [192, 575, 0.42],
      blocked: [160, 114, 0.10],
      crumble: [210, 51, 0.18],
      form: [76, 224, 0.36],
      brace: [162, 315, 0.28],
    };
    const [start, end, duration] = notes[kind];
    const harmonics = kind === 'repair' ? [1, 1.5, 2] : [1, 2];
    harmonics.forEach((ratio, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const t = now + i * 0.02;
      osc.type = i === 0 ? kind === 'crumble' ? 'sawtooth' : 'triangle' : 'sine';
      osc.frequency.setValueAtTime(start * ratio, t);
      osc.frequency.exponentialRampToValueAtTime(end * ratio, t + duration * 0.78);
      gain.gain.setValueAtTime(0.001, t);
      gain.gain.exponentialRampToValueAtTime(0.07 / (i + 1), t + duration * 0.17);
      gain.gain.exponentialRampToValueAtTime(0.001, t + duration);
      osc.connect(gain).connect(this.masterGain!);
      osc.start(t);
      osc.stop(t + duration);
    });
  }

  public playSpatialCue(kind: SpatialCue, distance: number, pan: number, strength: number): void {
    const ctx = this.ctx;
    if (!ctx || !this.masterGain || this.muted || this.spatialVoices >= 8) return;
    const [start, end, duration, noise] = {
      converge: [61, 173, 0.44, 0.36], repulse: [161, 34, 0.38, 0.85],
      'blue-launch': [140, 340, 0.19, 0.26],
      'red-launch': [397, 125, 0.22, 0.42], 'purple-launch': [93, 28, 0.55, 0.66],
      carve: [104, 41, 0.21, 0.57], blocked: [212, 78, 0.21, 0.28],
      neutral: [469, 612, 0.24, 0.05], resist: [756, 349, 0.18, 0.11],
    }[kind];
    const t = ctx.currentTime;
    const amplitude = strength / (1 + distance * 0.052);
    const dest = this.createPanNode(ctx, pan);
    this.spatialVoices++;
    for (const [i, ratio] of [1, kind === 'purple-launch' ? 3.02 : 1.99].entries()) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const onset = kind === 'converge' ? 0.2 : 0.012;
      osc.type = i === 0 ? 'sine' : 'triangle';
      osc.frequency.setValueAtTime(start * ratio, t);
      osc.frequency.exponentialRampToValueAtTime(end * ratio, t + duration * 0.9);
      gain.gain.setValueAtTime(0.0002, t);
      gain.gain.exponentialRampToValueAtTime((i ? 0.049 : 0.18) * amplitude, t + onset);
      gain.gain.exponentialRampToValueAtTime(0.0002, t + duration);
      osc.connect(gain).connect(dest);
      osc.start(t);
      osc.stop(t + duration + 0.025);
      if (!i) osc.onended = () => {
        this.spatialVoices--;
        if (dest !== this.masterGain) dest.disconnect();
      };
    }
    if (this.noiseBuffer && noise > 0.1) {
      const source = ctx.createBufferSource();
      const filter = ctx.createBiquadFilter();
      const gain = ctx.createGain();
      source.buffer = this.noiseBuffer;
      filter.type = 'bandpass';
      filter.Q.value = kind === 'converge' ? 1.3 : 0.55;
      filter.frequency.setValueAtTime(kind === 'converge' ? 270 : 2180, t);
      filter.frequency.exponentialRampToValueAtTime(kind === 'converge' ? 1050 : 140, t + duration * 0.92);
      gain.gain.setValueAtTime(0.0002, t);
      gain.gain.exponentialRampToValueAtTime(0.28 * noise * amplitude, t + (kind === 'converge' ? 0.18 : 0.008));
      gain.gain.exponentialRampToValueAtTime(0.0002, t + duration);
      source.connect(filter).connect(gain).connect(dest);
      source.start(t);
      source.stop(t + duration);
    }
  }

  public setSpatialLoop(level: number, charge: number, dual: boolean, pan = 0): void {
    const ctx = this.ctx;
    if (!ctx || !this.masterGain || !this.noiseBuffer) return;
    const t = ctx.currentTime;
    if (level <= 0 || this.muted) {
      const loop = this.spatialLoop;
      if (loop) {
        this.spatialLoop = undefined;
        loop.gain.gain.setTargetAtTime(0.0001, t, 0.02);
        for (const node of [loop.air, ...loop.oscillators]) node.stop(t + 0.12);
        loop.air.onended = () => { if (loop.pan !== this.masterGain) loop.pan.disconnect(); };
      }
      return;
    }
    if (!this.spatialLoop) {
      const gain = ctx.createGain();
      gain.gain.value = 0.0001;
      const dest = this.createPanNode(ctx, pan);
      gain.connect(dest);
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.Q.value = 1.2;
      const air = ctx.createBufferSource();
      air.buffer = this.noiseBuffer;
      air.loop = true;
      air.connect(filter).connect(gain);
      air.start();
      const oscillators = [61, 92].map((frequency) => {
        const osc = ctx.createOscillator();
        const amp = ctx.createGain();
        amp.gain.value = 0.18;
        osc.frequency.value = frequency;
        osc.connect(amp).connect(gain);
        osc.start();
        return osc;
      });
      this.spatialLoop = { oscillators, air, filter, gain, pan: dest };
    }
    const loop = this.spatialLoop;
    loop.gain.gain.setTargetAtTime(Math.min(1, level) * 0.115, t, 0.04);
    loop.filter.frequency.setTargetAtTime(340 + charge * 790, t, 0.06);
    loop.oscillators[0].frequency.setTargetAtTime(64 + charge * 84, t, 0.06);
    loop.oscillators[1].frequency.setTargetAtTime(dual ? 238 - charge * 90 : 96 + charge * 45, t, 0.06);
    if (loop.pan instanceof StereoPannerNode) loop.pan.pan.setTargetAtTime(Math.max(-1, Math.min(1, pan)), t, 0.06);
  }

  public setLightningLoop(active: boolean, intensity = 1): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer) return;
    const t = this.ctx.currentTime;
    const level = active && !this.muted ? Math.max(0.05, Math.min(1, intensity)) : 0;
    if (level > 0.02 && !this.lightningLoop) {
      const source = this.ctx.createBufferSource();
      source.buffer = this.noiseBuffer;
      source.loop = true;
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = 2400;
      filter.Q.value = 2.6;
      const gain = this.ctx.createGain();
      gain.gain.value = 0.0001;
      source.connect(filter).connect(gain).connect(this.masterGain);
      source.start(t);
      this.lightningLoop = { source, filter, gain };
    }
    if (!this.lightningLoop) return;
    this.lightningLoop.gain.gain.setTargetAtTime(Math.max(0.0001, level * 0.09), t, 0.04);
    this.lightningLoop.filter.frequency.setTargetAtTime(1950 + level * 1450, t, 0.05);
  }

  public playLightningCue(
    kind: 'bolt' | 'chain' | 'leader' | 'strike' | 'pulse' | 'spark' | 'blocked',
    distance = 0,
    pan = 0,
    hopCount = 1
  ): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const nowMs = performance.now();
    if (kind === 'spark' && nowMs - this.lastLightningCueMs < 48) return;
    if (this.activeLightningVoices >= 10) return;
    this.lastLightningCueMs = nowMs;

    const ctx = this.ctx;
    const t = ctx.currentTime;
    const atten = Math.max(0.18, 1 / (1 + distance * 0.04));
    const dest = this.createPanNode(ctx, pan);

    if (kind === 'blocked') {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(195, t);
      osc.frequency.exponentialRampToValueAtTime(110, t + 0.09);
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(0.08, t + 0.008);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.1);
      osc.connect(g).connect(this.masterGain);
      osc.start(t);
      osc.stop(t + 0.11);
      return;
    }

    this.activeLightningVoices++;
    let cleanupDone = false;
    const finishVoice = () => {
      if (cleanupDone) return;
      cleanupDone = true;
      this.activeLightningVoices = Math.max(0, this.activeLightningVoices - 1);
      if (dest instanceof StereoPannerNode) dest.disconnect();
    };

    // High-voltage transient snap
    if (this.noiseBuffer) {
      const n = ctx.createBufferSource();
      n.buffer = this.noiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = kind === 'strike' ? 'lowpass' : 'bandpass';
      bp.Q.value = kind === 'spark' ? 3.2 : 1.5;
      const dur = kind === 'strike' ? 0.52 : kind === 'chain' ? 0.24 : kind === 'leader' ? 0.12 : 0.16;
      bp.frequency.setValueAtTime(
        kind === 'strike' ? 3800 : kind === 'spark' ? 4200 : kind === 'leader' ? 2800 : 3200,
        t
      );
      bp.frequency.exponentialRampToValueAtTime(kind === 'strike' ? 140 : 620, t + dur);
      const ng = ctx.createGain();
      const peak = (kind === 'strike' ? 0.34 : kind === 'pulse' ? 0.24 : kind === 'bolt' ? 0.22 : 0.15) * atten;
      ng.gain.setValueAtTime(0.001, t);
      ng.gain.linearRampToValueAtTime(peak, t + 0.004);
      ng.gain.exponentialRampToValueAtTime(0.001, t + dur);
      n.connect(bp).connect(ng).connect(dest);
      n.start(t, Math.random() * 0.5);
      n.stop(t + dur + 0.02);
      n.onended = finishVoice;
    } else {
      finishVoice();
    }

    // Crisp electric chirp / thunder sub
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    if (kind === 'strike') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(185, t);
      osc.frequency.exponentialRampToValueAtTime(30, t + 0.68);
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(0.36 * atten, t + 0.008);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.72);
      osc.connect(g).connect(dest);
      osc.start(t);
      osc.stop(t + 0.74);

      if (this.noiseBuffer) {
        const rumble = ctx.createBufferSource();
        rumble.buffer = this.noiseBuffer;
        const rLp = ctx.createBiquadFilter();
        rLp.type = 'lowpass';
        rLp.frequency.setValueAtTime(480, t + 0.05);
        rLp.frequency.exponentialRampToValueAtTime(85, t + 0.82);
        const rGain = ctx.createGain();
        rGain.gain.setValueAtTime(0.001, t);
        rGain.gain.linearRampToValueAtTime(0.24 * atten, t + 0.06);
        rGain.gain.exponentialRampToValueAtTime(0.001, t + 0.85);
        rumble.connect(rLp).connect(rGain).connect(dest);
        rumble.start(t, Math.random() * 0.4);
        rumble.stop(t + 0.88);
      }
    } else if (kind === 'chain') {
      const hops = Math.min(6, Math.max(1, hopCount));
      for (let h = 0; h < hops; h++) {
        const dt = h * 0.026;
        const hopOsc = ctx.createOscillator();
        const hg = ctx.createGain();
        hopOsc.type = 'square';
        hopOsc.frequency.setValueAtTime(1400 - h * 110, t + dt);
        hopOsc.frequency.exponentialRampToValueAtTime(420, t + dt + 0.045);
        hg.gain.setValueAtTime(0.001, t + dt);
        hg.gain.linearRampToValueAtTime(0.055 * atten * Math.pow(0.84, h), t + dt + 0.003);
        hg.gain.exponentialRampToValueAtTime(0.001, t + dt + 0.05);
        hopOsc.connect(hg).connect(dest);
        hopOsc.start(t + dt);
        hopOsc.stop(t + dt + 0.055);
      }
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(780, t);
      osc.frequency.exponentialRampToValueAtTime(220, t + 0.09);
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(0.06 * atten, t + 0.004);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.1);
      osc.connect(g).connect(dest);
      osc.start(t);
      osc.stop(t + 0.11);
    } else {
      osc.type = kind === 'pulse' ? 'sawtooth' : 'square';
      const f0 = kind === 'leader' ? 1900 : kind === 'pulse' ? 620 : kind === 'spark' ? 2100 : 1250;
      const f1 = kind === 'pulse' ? 120 : 280;
      const dur = kind === 'pulse' ? 0.16 : 0.075;
      osc.frequency.setValueAtTime(f0, t);
      osc.frequency.exponentialRampToValueAtTime(f1, t + dur);
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime((kind === 'spark' ? 0.035 : 0.065) * atten, t + 0.003);
      g.gain.exponentialRampToValueAtTime(0.001, t + dur);
      osc.connect(g).connect(dest);
      osc.start(t);
      osc.stop(t + dur + 0.01);
    }
  }

  public playExplosionCue(
    kind: 'burst' | 'charged' | 'cone' | 'place' | 'detonate' | 'clear',
    distance = 0,
    pan = 0,
    strength = 1.0
  ): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const atten = Math.max(0.18, 1 / (1 + distance * 0.032));
    const dest = this.createPanNode(ctx, pan);

    if (kind === 'place' || kind === 'clear') {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(kind === 'place' ? 320 : 240, t);
      osc.frequency.exponentialRampToValueAtTime(kind === 'place' ? 560 : 120, t + 0.09);
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(0.09 * atten, t + 0.008);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.11);
      osc.connect(g).connect(dest);
      osc.start(t);
      osc.stop(t + 0.12);
      osc.onended = () => {
        if (dest instanceof StereoPannerNode) dest.disconnect();
      };
      return;
    }

    const heavy = kind === 'charged' || kind === 'detonate';
    const nowMs = performance.now();
    if (nowMs - this.lastExplosionAudioMs < 35 || this.activeExplosionVoices >= 4) return;
    this.lastExplosionAudioMs = nowMs;
    this.activeExplosionVoices++;

    const dur = heavy ? 0.52 : kind === 'cone' ? 0.34 : 0.28;
    const amp = (heavy ? 0.36 : 0.25) * Math.min(1.2, strength) * atten;

    const sub = ctx.createOscillator();
    const sg = ctx.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(heavy ? 128 : 155, t);
    sub.frequency.exponentialRampToValueAtTime(28, t + dur * 0.85);
    sg.gain.setValueAtTime(0.001, t);
    sg.gain.linearRampToValueAtTime(amp, t + 0.006);
    sg.gain.exponentialRampToValueAtTime(0.001, t + dur * 0.9);
    sub.connect(sg).connect(dest);
    sub.start(t);
    sub.stop(t + dur);
    sub.onended = () => {
      this.activeExplosionVoices = Math.max(0, this.activeExplosionVoices - 1);
      if (dest instanceof StereoPannerNode) dest.disconnect();
    };

    if (this.noiseBuffer) {
      const n = ctx.createBufferSource();
      n.buffer = this.noiseBuffer;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(kind === 'cone' ? 3200 : 2550, t);
      lp.frequency.exponentialRampToValueAtTime(130, t + dur * 1.15);
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.001, t);
      ng.gain.linearRampToValueAtTime(amp * 0.92, t + 0.005);
      ng.gain.exponentialRampToValueAtTime(0.001, t + dur * 1.15);
      n.connect(lp).connect(ng).connect(dest);
      n.start(t, Math.random() * 0.35);
      n.stop(t + dur * 1.18);
    }
  }
}
