import * as THREE from 'three';
import { Reflector } from 'three/examples/jsm/objects/Reflector.js';
import { QualityPreset } from './config';
import { VALLEY } from './worldLayout';
import { WaterNoiseLUT } from './waterNoise';

const VERTEX = /* glsl */ `
  uniform float uTime;
  uniform vec3 uWind;
  uniform float uWaterDetail;
  attribute float depthBelowSurface;
  attribute vec2 waterFlow;
  varying vec3 vWorld;
  varying vec2 vFlow;
  varying vec2 vWaveGradient;
  varying float vDepth;

  void main() {
    vec4 world = modelMatrix * vec4(position, 1.);
    float shore = smoothstep(.0,.65,depthBelowSurface);
    float wind = length(uWind);
    float amp = (.021 + .078 * wind) * shore * (1. - length(waterFlow) * .66);
    vec2 a = vec2(.72,.45), b = vec2(-.38,1.1);
    float phaseA = dot(world.xz,a) + uTime * (1.3 + wind*.64);
    float phaseB = dot(world.xz,b) - uTime * 1.69;
    world.y += amp * (sin(phaseA) + .40*sin(phaseB)) * uWaterDetail;
    vWaveGradient = -amp * (cos(phaseA)*a + .40*cos(phaseB)*b) * uWaterDetail;
    vWorld = world.xyz;
    vDepth = depthBelowSurface;
    vFlow = waterFlow;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

const FRAGMENT = /* glsl */ `
  uniform sampler2D uNoise;
  uniform sampler2D uMirror;
  uniform mat4 uMirrorMatrix;
  uniform float uMirrorStrength;
  uniform float uWaterLevel;
  uniform float uWaterDetail;
  uniform float uTime;
  uniform vec3 uSunDir;
  uniform vec3 uHorizon;
  uniform vec3 uZenith;
  uniform vec3 uWind;
  uniform float uDay;
  uniform float uCloud;
  uniform float uFog;
  uniform float uRain;
  uniform vec4 uRipples[8];
  varying vec3 vWorld;
  varying vec2 vFlow;
  varying vec2 vWaveGradient;
  varying float vDepth;

  void main() {
    vec3 eye = cameraPosition - vWorld;
    float range = length(eye);
    vec3 viewDir = normalize(eye);
    float night = mix(.19,1.,uDay);
    vec2 wind = uWind.xz;
    vec2 advection = vFlow * .63 + wind * .16;
    vec2 p = vWorld.xz - advection * uTime;
    vec3 large = texture2D(uNoise,p*.13).rgb;
    vec3 fine = vec3(.5);
    if (uWaterDetail > .55) {
      vec2 crossed = mat2(.82,.57,-.57,.82) * (vWorld.xz + (wind.yx*.12-vFlow*.38)*uTime);
      fine = texture2D(uNoise,crossed*.27).rgb;
    }
    float near = 1. - smoothstep(22.,110.,range);
    vec2 gradient = vWaveGradient + (large.gb-.5)*(.40+length(wind)*.18) + (fine.gb-.5)*.29*near;
    float ripple = 0.;
    if (uWaterDetail > .55 && range < 36.) {
      for (int i=0; i<8; ++i) {
        vec4 ring = uRipples[i];
        float age = uTime - ring.z;
        if (age > 0. && age < 1.4) {
          vec2 from = vWorld.xz - ring.xy;
          float dist = length(from);
          float band = dist - age * 2.9;
          float crest = cos(band*17.) * exp(-band*band*10.) * (1.-age/1.4) * ring.w;
          gradient += from / max(.03,dist) * crest * .049;
          ripple += max(crest,0.) * .030;
        }
      }
    }
    vec3 normal = normalize(vec3(gradient.x,1.,gradient.y));
    if (cameraPosition.y < uWaterLevel - .03 && !gl_FrontFacing) {
      float angle = abs(dot(normal, viewDir));
      float movement = smoothstep(.18, .78, large.r * .68 + fine.r * .32);
      vec3 waterTint = mix(vec3(.038,.15,.19), vec3(.26,.56,.56), .22 + angle*.41 + movement*.30) * night;
      float transparency = mix(.86, .52, angle);
      gl_FragColor = vec4(waterTint, transparency * smoothstep(0.,.055,vDepth));
      return;
    }
    vec3 ray = reflect(-viewDir,normal);
    float facing = clamp(dot(normal,viewDir),0.,1.);
    float fresnel = .038 + .962 * pow(1.-facing,5.);
    float deep = 1. - exp(-vDepth * .92);
    vec3 bed = mix(vec3(.23,.30,.19),vec3(.029,.139,.155),deep);
    float caustic = pow(max(0.,1.-abs(large.r-fine.r)*4.),4.);
    bed = (bed + vec3(.12,.144,.10)*caustic*exp(-3.*vDepth)*.46*near) * night;
    vec3 reflection = mix(uHorizon,uZenith,smoothstep(.02,.64,ray.y));
    if (uMirrorStrength > .001) {
      vec4 screen = uMirrorMatrix * vec4(vWorld.x,uWaterLevel,vWorld.z,1.);
      vec2 uv = screen.xy / max(screen.w,.001) + gradient*.027;
      vec2 edge = min(uv,1.-uv);
      float valid = smoothstep(.0,.06,min(edge.x,edge.y)) * step(.0,screen.w);
      reflection = mix(reflection,texture2D(uMirror,clamp(uv,0.,1.)).rgb,uMirrorStrength*valid);
    }
    vec3 color = mix(bed,reflection,fresnel*.88);
    vec3 halfVec = normalize(uSunDir+viewDir);
    float glint = pow(max(dot(normal,halfVec),0.),mix(95.,38.,uCloud));
    color += vec3(1.,.87,.65) * glint * uDay * (1.-uCloud*.91) * (.6 + near*.2);
    float edge = .11 + .21 * smoothstep(.30,.59,large.r);
    float bank = smoothstep(.007,.039,vDepth) * (1.-smoothstep(edge*.56,edge,vDepth));
    float strands = smoothstep(.39,.60,large.r*.72+fine.r*.28);
    float backwash = pow(.5+.5*sin(vDepth*24.+uTime*1.85+large.r*7.),8.) * exp(-vDepth*5.);
    float foam = min(.73,bank * strands * .84 + backwash * strands * .30);
    color = mix(color,vec3(.67,.79,.71)*night,foam);
    color += (ripple + uRain * .012 * max(0.,fine.r-.44)) * max(.27,uDay);
    color = mix(color,uHorizon,smoothstep(mix(116.,9.,uFog),mix(440.,54.,uFog),range));
    float alpha = clamp(.39 + deep*.52 + fresnel*.37 + foam*.35,0.,.99);
    gl_FragColor = vec4(color,alpha * smoothstep(0.,.055,vDepth));
  }
`;

export class ValleyWater {
  private readonly lookup = new WaterNoiseLUT(128);
  private readonly reflectionMatrix = new THREE.Matrix4();
  private readonly inverseMirror = new THREE.Matrix4();
  private readonly ripples = Array.from({ length: 8 }, () => new THREE.Vector4(0, 0, -100, 0));
  private readonly surface = new THREE.Group();
  private readonly bounds: THREE.Box3[] = [];
  private readonly frustum = new THREE.Frustum();
  private readonly viewProjection = new THREE.Matrix4();
  private readonly visibility = new Map<THREE.Object3D, boolean>();
  private rippleCursor = 0;
  private mirror?: Reflector;
  private lastReflectionAt = -Infinity;
  private lastWeather = -1;
  private readonly uniforms = {
    uNoise: { value: this.lookup.getTexture() },
    uMirror: { value: this.lookup.getTexture() as THREE.Texture },
    uMirrorMatrix: { value: this.reflectionMatrix },
    uMirrorStrength: { value: 0 },
    uWaterLevel: { value: VALLEY.waterLevel },
    uWaterDetail: { value: 1 },
    uRipples: { value: this.ripples },
  };

  constructor(group: THREE.Group, geometries: THREE.BufferGeometry[], environmentUniforms: Record<string, THREE.IUniform>) {
    const material = new THREE.ShaderMaterial({
      uniforms: { ...environmentUniforms, ...this.uniforms },
      vertexShader: VERTEX, fragmentShader: FRAGMENT, side: THREE.DoubleSide,
      transparent: true, depthWrite: false,
    });
    this.surface.name = 'Silverbrook water surface';
    for (const geometry of geometries) {
      geometry.computeBoundingBox();
      geometry.computeBoundingSphere();
      this.bounds.push(geometry.boundingBox!.clone().expandByScalar(.16));
      this.surface.add(new THREE.Mesh(geometry, material));
    }
    group.add(this.surface);
  }

  public setQuality(quality: QualityPreset): void {
    this.uniforms.uWaterDetail.value = quality === 'low' ? .4 : 1;
    this.lastReflectionAt = -Infinity;
    if (quality !== 'high' && this.mirror) {
      this.mirror.dispose();
      this.mirror.geometry.dispose();
      this.mirror = undefined;
      this.uniforms.uMirror.value = this.lookup.getTexture();
      this.uniforms.uMirrorStrength.value = 0;
    }
  }

  public splash(x: number, z: number, time: number, strength: number): void {
    this.ripples[this.rippleCursor].set(x, z, time, strength);
    this.rippleCursor = (this.rippleCursor + 1) % this.ripples.length;
  }

  public prepare(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera,
    quality: QualityPreset, weatherKey: number, exclusions: readonly THREE.Object3D[]): void {
    this.uniforms.uMirrorStrength.value = 0;
    if (quality !== 'high' || camera.position.y < VALLEY.waterLevel + .35 || camera.position.y > 38) return;
    camera.updateMatrixWorld();
    this.frustum.setFromProjectionMatrix(this.viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    if (!this.bounds.some((box) => box.distanceToPoint(camera.position) < 47 && this.frustum.intersectsBox(box))) return;
    if (!this.mirror) {
      this.mirror = new Reflector(new THREE.PlaneGeometry(1,1), {
        textureWidth: 384, textureHeight: 256, clipBias: .003, multisample: 0,
      });
      this.mirror.rotation.x = -Math.PI/2;
      this.mirror.position.y = VALLEY.waterLevel;
      this.mirror.updateMatrixWorld();
      this.inverseMirror.copy(this.mirror.matrixWorld).invert();
      this.uniforms.uMirror.value = this.mirror.getRenderTarget().texture;
    }
    const now = performance.now();
    if (now - this.lastReflectionAt >= 125 || weatherKey !== this.lastWeather) {
      this.lastReflectionAt = now;
      this.lastWeather = weatherKey;
      this.surface.visible = false;
      for (const object of exclusions) {
        this.visibility.set(object,object.visible);
        object.visible = false;
      }
      try {
        const mirror = this.mirror;
        const material = mirror.material as THREE.ShaderMaterial;
        mirror.onBeforeRender(renderer,scene,camera,mirror.geometry,material,this.surface);
        this.reflectionMatrix.copy(material.uniforms.textureMatrix.value as THREE.Matrix4).multiply(this.inverseMirror);
      } finally {
        this.surface.visible = true;
        this.visibility.forEach((visible, object) => { object.visible = visible; });
        this.visibility.clear();
      }
    }
    this.uniforms.uMirrorStrength.value = .74;
  }
}
