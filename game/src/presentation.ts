import { LEGACY_VALLEY, districtLandmark } from './districtLayout';
import * as THREE from 'three';
import { LoadedCharacterAssets } from './assetLoader';
import { SorcererCharacter } from './character';
import { CharacterId, CONFIG } from './config';
import { getTerrainHeight } from './terrain';
import { REGIONS, VALLEY, regionAt } from './worldLayout';

export function valleyLocation(position: THREE.Vector3): string {
  if (!LEGACY_VALLEY) return districtLandmark(position.x, position.z);
  const id = regionAt(position.x, position.z);
  return id ? REGIONS[id].name : 'Windmere Valley';
}

export class CharacterStage {
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(34, 1, 0.05, 40);
  private readonly bodies = new Map<CharacterId, SorcererCharacter>();
  private current?: SorcererCharacter;
  private bearing = 0.32;
  private zoom = 4.2;
  private tilt = 0.13;

  constructor(environment: THREE.Texture | null) {
    this.scene.background = new THREE.Color('#202c36');
    this.scene.fog = new THREE.Fog('#202c36', 6, 15);
    this.scene.environment = environment;
    this.scene.environmentIntensity = 0.44;
    this.scene.add(new THREE.HemisphereLight(0xdcebe6, 0x657162, 1.8));
    const key = new THREE.DirectionalLight(0xffe6bd, 2.8);
    key.position.set(-2, 4, 5);
    const rim = new THREE.DirectionalLight(0xb2e4f2, 2.0);
    rim.position.set(2, 2, -3);
    this.scene.add(key, rim);
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(35, 35),
      new THREE.MeshStandardMaterial({ color: 0x2a3742, roughness: 1 })
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.22;
    this.scene.add(floor);
    const plinth = new THREE.Mesh(
      new THREE.CylinderGeometry(0.78, 0.87, 0.22, 12),
      new THREE.MeshStandardMaterial({ color: 0x788b94, roughness: 0.92, flatShading: true })
    );
    plinth.position.y = -0.11;
    this.scene.add(plinth);
    const inlay = new THREE.Mesh(
      new THREE.RingGeometry(0.60, 0.615, 64),
      new THREE.MeshStandardMaterial({ color: 0xd7ac76, metalness: 0.4, roughness: 0.45 })
    );
    inlay.position.y = 0.002;
    inlay.rotation.x = -Math.PI / 2;
    this.scene.add(inlay);
    const contact = new THREE.Mesh(new THREE.PlaneGeometry(1.10, 1.10), new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      vertexShader: `varying vec2 p; void main() { p=uv-.5; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
      fragmentShader: `varying vec2 p; void main() { gl_FragColor=vec4(.12,.18,.13,(1.-smoothstep(.04,.48,length(p)))*.39); }`,
    }));
    contact.position.y = 0.004;
    contact.rotation.x = -Math.PI / 2;
    this.scene.add(contact);
  }

  public show(id: CharacterId, asset: LoadedCharacterAssets): void {
    this.current?.root.removeFromParent();
    let body = this.bodies.get(id);
    if (!body) {
      body = new SorcererCharacter(asset);
      this.bodies.set(id, body);
    }
    this.current = body;
    this.scene.add(body.root);
  }

  public rotate(dx: number, dy: number): void {
    this.bearing -= dx * 0.012;
    this.tilt = THREE.MathUtils.clamp(this.tilt + dy * 0.006, -0.14, 0.42);
  }

  public changeZoom(amount: number): void {
    this.zoom = THREE.MathUtils.clamp(this.zoom + amount, 3.35, 5.45);
  }

  public render(renderer: THREE.WebGLRenderer, dt: number, reduced: boolean): void {
    if (!this.current) return;
    this.current.update(dt, {
      horizSpeed: 0, maxRunSpeed: CONFIG.player.sprintSpeed, grounded: true, verticalVel: 0,
      inFocus: false, castTriggerAge: 10, aimPitch: 0, castAngleRad: 0,
    });
    if (!reduced) this.bearing += dt * 0.15;
    const width = window.innerWidth;
    const height = window.innerHeight;
    const narrow = width < 700;
    this.camera.setViewOffset(width, height, narrow ? 0 : -width * 0.20, narrow ? height * 0.14 : 0, width, height);
    this.camera.position.set(Math.sin(this.bearing) * this.zoom, 0.91 + this.tilt * this.zoom, Math.cos(this.bearing) * this.zoom);
    this.camera.lookAt(0, 0.77, 0);
    renderer.render(this.scene, this.camera);
  }
}

const shot = new THREE.Vector3();
const target = new THREE.Vector3();
const shotFocus = new THREE.Vector3();
const previousDirection = new THREE.Vector3();
const newDirection = new THREE.Vector3();

export function frameValleyMenu(
  camera: THREE.PerspectiveCamera, time: number, archive: boolean, preview: string,
  reduced: boolean, entering: boolean, dt: number
): THREE.Vector3 {
  const sway = reduced ? 0 : Math.sin(time * Math.PI * 2 / 28);
  if (!LEGACY_VALLEY) {
    if (!archive) {
      shot.set(-128.7 + sway * .68, 8.8 + sway * .12, -38.0);
      target.set(-120, 6.4, -74.0);
    } else if (preview === 'flight' || preview === 'super-speed' || preview === 'portals') {
      shot.set(-41 + sway * 1.8, 22.4, 42);
      target.set(11, 3.2, -14);
    } else if (preview === 'water') {
      shot.set(21 + sway * .7, 7.1, -21);
      target.set(50, 2.2, -38);
    } else {
      shot.set(-23 + sway * .66, 8.8, 28);
      target.set(9, 4.3, -19);
    }
  } else if (!archive) {
    shot.set(VALLEY.spawn[0] - 5 + sway * .68, 19.7 + sway * .15, VALLEY.spawn[1] + 6.1);
    target.set(-15, 8.3, -7);
  } else if (preview === 'dismantle') {
    shot.set(-137 + sway * 2.7, 12.0, -38);
    target.set(-106, 7.1, -67);
  } else if (preview === 'flight' || preview === 'super-speed') {
    shot.set(-71 + sway * 2.2, 42.0, 88);
    target.set(31, 6.5, -32);
  } else if (preview === 'teleport') {
    shot.set(-38 + sway * 1.9, 17.5, 42);
    target.set(-2, 6.8, -14);
  } else if (preview === 'swap') {
    shot.set(6 + sway * 1.8, 5.9, 6);
    target.set(-17, 5.0, -19);
  } else if (preview === 'telekinesis') {
    shot.set(8 + sway * 1.8, 6.2, 13);
    target.set(-2, 4.2, 2);
  } else if (preview === 'fire') {
    shot.set(66 + sway * 2.0, 9.2, -55);
    target.set(92, 4.2, -72);
  } else if (preview === 'air') {
    shot.set(-64 + sway * 2.2, 23.5, 118);
    target.set(-85, 15.5, 102);
  } else if (preview === 'earth') {
    shot.set(122 + sway * 2.1, 14.5, -86);
    target.set(142, 4.0, -113);
  } else if (preview === 'water') {
    shot.set(50 + sway * 2.4, 11.2, 30);
    target.set(68, 1.2, 12);
  } else if (preview === 'portals') {
    shot.set(22 + sway * 2.2, 12.5, -8);
    target.set(-6, 5.2, -16);
  } else if (preview === 'size') {
    shot.set(70 + sway * 2.0, 9.6, -54);
    target.set(92, 4.4, -72);
  } else {
    shot.set(41 + sway * 2.2, 17.5, 53);
    target.set(92, 2.2, 79);
  }
  const blend = entering || reduced ? 1 : 1 - Math.exp(-dt * 3.3);
  camera.position.lerp(shot, blend);
  camera.getWorldDirection(previousDirection);
  newDirection.copy(target).sub(camera.position).normalize();
  previousDirection.lerp(newDirection, blend);
  camera.lookAt(target.copy(camera.position).add(previousDirection));
  return shotFocus.set(shot.x, getTerrainHeight(shot.x, shot.z), shot.z);
}
