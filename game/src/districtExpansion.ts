import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import type { BreakwaterDistrict } from './breakwaterDistrict';
import { buildWindowBays, facadeStyle } from './districtArchitecture';
import { DISTRICT_TRAILS, EXPANSION_BUILDINGS, MILL_POND, inDistrictStreet, type DistrictBuilding } from './districtLayout';
import { DISTRICT_PROPS } from './districtProps';
import { buildLarchStreets, furnishLarchGarden } from './larchTerrace';
import { MaterialId } from './materials';
import { buildMarketStreets, furnishMarketStreets } from './marketSquare';
import { buildWorkingWaterfront, furnishWorkingWaterfront } from './workingWaterfront';
import { PhysicsRegistry, SliceableEntity } from './physics';
import { createBoulderPoly } from './slicer';
import { getTerrainHeight, waterAt } from './terrain';

const SLAB = 0x7c898d;
const FRAME = 0x395561;
const STEEL = 0x596f78;
const WALK = 0xb0ada0;
const TIMBER = 0x8d633f;
const GLASS = 0x64b1c7;
const UP = new THREE.Vector3(0, 1, 0);

type Door = { kind: 'hinged'; hinge: THREE.Vector3; width: number }
  | { kind: 'sliding'; closed: THREE.Vector3; openX: number };

export class DistrictExpansion {
  private readonly doors = new Map<number, Door>();

  constructor(private readonly district: BreakwaterDistrict, private readonly physics: PhysicsRegistry) {}

  public buildStatic(): void {
    buildMarketStreets(this.district);
    buildLarchStreets(this.district);
    buildWorkingWaterfront(this.district);
    for (const [x, z, w, d] of [
      [-94, -89, 9, 11], [-150, -91, 13, 11],
    ]) {
      this.district.solidBox([w, .16, d], x, getTerrainHeight(x, z) + .055, z, WALK);
    }
    for (const b of EXPANSION_BUILDINGS) {
      const base = getTerrainHeight(b.x, b.z);
      const floor = this.district.buildingDatum([b.width, .35, b.depth], b.x, b.z) + .25;
      if (floor - base > .34) this.district.solidBox([2.8, floor - base - .21, .8], b.x - b.width * .27,
        (floor + base - .21) / 2, b.z + b.depth / 2 + .38, WALK);
    }
    for (const [x, z, w, h, d, model] of [
      [-154, 67, 11, 7.1, 10, 'gardenHouse'],
      [-104, 89, 11, 7.5, 9, 'gardenHouse'], [-146, 89, 11, 7.5, 9, 'gableHouse'],
      [-156, -40, 13, 17, 12, 'corner'], [-86, -100, 13, 14, 10, 'office'],
      [-121, -96, 14, 18, 10, 'office'], [-148, -23, 10, 12, 11, 'corner'],
      [-67, -118, 11, 7, 8, 'shed'], [13, -139, 4, 17, 4, 'stack'],
    ] as const) {
      const y = this.district.buildingDatum([w, h, d], x, z);
      this.district.authorBuilding(model, [w, h, d], x, z, y);
    }
    for (const [name, legend, x, z, width] of [
      ['MARKET SQUARE', 'SHOPS / EXCHANGE / TRANSIT', -131, -25, 5.4],
      ['LARCH TERRACE', 'RESIDENTIAL / BEACON WOOD', -129, 43, 4.7],
      ['NORTH FREIGHT', 'LOADING / PILOT BASIN', -13, -105, 5.2],
      ['SLATE CUT', 'QUARRY / LOOKOUT', -165, -104, 4.5],
      ['BEACON WOOD', 'MILL POND / RIDGE TRAIL', -126, 114, 5.0],
      ['PILOT BASIN', 'STATION / PUBLIC PIER', 65, -86, 4.2],
    ] as const) {
      this.district.roadsideSign(name, legend, x, getTerrainHeight(x, z) + 2.5, z, width);
    }
    for (let j = 0; j < 6; j++) for (let i = 0; i < 9; i++) {
      const seed = i * 11.3 + j * 3.8;
      const x = -194 + i * 11 + Math.sin(seed) * 3;
      const z = 112 + j * 13 + Math.cos(seed * 1.8) * 4;
      if (i < 5 || this.onTrail(x, z) || waterAt(x, z)) continue;
      const h = 4.6 + (Math.cos(seed) + 1) * 1.8;
      this.district.scenic(j % 3 ? 'tree' : 'shrub', [h * .77, h * .95, h * .7], x, z, seed);
    }
  }

  private onTrail(x: number, z: number): boolean {
    return DISTRICT_TRAILS.some((r) => Math.abs(x - r.x) < r.w / 2 + 3 && Math.abs(z - r.z) < r.d / 2 + 3);
  }

  public spawnProps(): void {
    this.doors.clear();
    for (const building of EXPANSION_BUILDINGS) this.build(building);
    furnishMarketStreets(this.district);
    furnishLarchGarden(this.district);
    furnishWorkingWaterfront(this.district, this.physics);
    this.bridge('Pilot Link', 47.5, -91, 25, 7.6);
    this.bridge('Pilot Pier', 81, -113, 17, 4.8);

    for (const [id, x, z, yaw] of [
      ['hatchback', -99, -64.2, Math.PI / 2], ['delivery', -88, -78, 0], ['sedan', -125.55, -34.2, 0],
      ['van', -111, -64.2, Math.PI / 2], ['sedan', -111.9, 61.9, Math.PI / 2], ['hatchback', -130.7, 74, 0],
      ['hatchback', -112, 32, Math.PI / 2], ['delivery', -16, -99, Math.PI / 2],
      ['loader', 5, -114.45, 0], ['loader', -177, -105, Math.PI / 2], ['van', 77, -92.8, Math.PI / 2],
      ['container', 17, -96, Math.PI / 2], ['container', 21, -100, Math.PI / 2],
      ['container', 13.8, -116, Math.PI / 2], ['container', -39, -123, 0],
      ['container', 61.7, -106.5, 0], ['tire', -20, -115, .4], ['tire', -17.5, -115.5, -.35],
    ] as const) this.prop(id, x, z, undefined, yaw);
    for (const [x, z] of [[-111,-33],[-139,-35],[-148,-32],[-97,-63],[-136,52],[-103,59],
      [-115,-45],[-101,-45],[-132,-40],[-99,79],[-137,76],[-124,104],[6.8,-116],[-21,-118],[63,-96],[74,-95]]) {
      this.prop('trashcan', x, z);
      if (!inDistrictStreet(x + 1.45, z)) this.prop('planter', x + 1.45, z);
    }
    for (const [x, z, yaw] of [[-102,73,0],[-104,73,0],[-104,29,0],[-107,29,0],[-111,29,0],
      [-146,62,Math.PI/2],[-146,65,Math.PI/2]]) {
      const size = [2.05, .95, .14] as const;
      this.district.part('Garden fence', size, x, getTerrainHeight(x, z) + .47, z, TIMBER, 'wood', true, undefined, 'fence', yaw);
    }
    for (const [x, z] of [[-140,-39],[-131,-57],[-112.5,-63.3],[-92,-61],[-124,59],[-144,54],
      [-121,90],[-13,-115],[23,-109],[-128,128],[-118,147]]) {
      const y = getTerrainHeight(x, z);
      this.district.part('Street bench', [1.9, .89, .64], x, y + .46, z, TIMBER, 'wood', false, undefined, 'bench');
      if (z < 110) this.district.part('Street lamp', [.36, 4.6, 1.35], x - 1.55, y + 2.3, z + 1.1,
        FRAME, 'metal', true, undefined, 'streetlight', Math.PI / 2);
    }
    for (const [x, z] of [[-23,-121],[-36,-119],[19,-116],[76,-95],[64,-107],[-188,-111],[-193,-120]]) {
      this.prop('barrier', x, z);
      this.prop('cone', x + 1.6, z + .45);
      this.district.part('Cargo box', [.78, .74, .74], x + .7, getTerrainHeight(x + .7, z - 1.4) + .39, z - 1.4,
        TIMBER, 'wood', false, undefined, 'crate', z * .23);
    }
    for (const [x, z, h] of [[-116,-41,4.6],[-147,-39,5.6],[-113,72,5.4],[-133,63,5.7],[-105,32,4.7]]) {
      this.district.part('Street tree', [h * .71, h, h * .74], x, getTerrainHeight(x, z) + h / 2,
        z, 0x567555, 'wood', true, undefined, 'tree', x * .19);
    }
    this.woodland();
  }

  private prop(id: keyof typeof DISTRICT_PROPS, x: number, z: number, floor = getTerrainHeight(x, z), yaw = 0): void {
    const prop = DISTRICT_PROPS[id];
    this.district.part(prop.name, prop.size, x, floor + prop.size[1] / 2 + .025, z, TIMBER, prop.kind,
      false, undefined, id, yaw);
  }

  private build(b: DistrictBuilding): void {
    const { id, name, x, z, width: w, depth: d, stories, use } = b;
    const footing = this.district.buildingDatum([w, .35, d], x, z, 0, false);
    const floor = footing + .25;
    const height = use === 'warehouse' ? 5.15 : 3.18;
    const foundation = id + '.foundation';
    this.physics.registerSupportNode(foundation, true);
    this.physics.tagPhaseDeck(this.district.part(name + ' footing', [w, .25, d], x, floor - .125, z, SLAB,
      'concrete', true, foundation));
    let deck = [foundation, foundation];
    for (let level = 0; level < stories; level++) {
      const y = floor + level * height;
      const roof = level === stories - 1;
      const top: string[] = [];
      for (const side of [-1, 1]) {
        const index = Number(side === 1);
        const support = deck[index];
        const beam = id + '.beam.' + level + '.' + side;
        const inset = .51;
        const columnHeight = height - .49;
        const columns = [-1, 1].map((front) => {
          const post = id + '.post.' + level + '.' + side + '.' + front;
          this.physics.registerSupportNode(post, false, [[support]]);
          this.district.part(name + ' load column', [.46, columnHeight, .46], x + side * (w / 2 - inset),
            y + columnHeight / 2, z + front * (d / 2 - inset), FRAME, 'concrete', true, post);
          return post;
        });
        this.physics.registerSupportNode(beam, false, [columns]);
        this.district.part(name + ' beam', [.50, .24, d - .50], x + side * (w / 2 - inset), y + height - .37,
          z, STEEL, 'metal', true, beam);
        const next = id + '.deck.' + (level + 1) + '.' + side;
        this.physics.registerSupportNode(next, false, [[beam]]);
        const slab = this.district.part(name + (roof ? ' roof slab' : ' floor slab'),
          [w / 2 + .03, .25, d + .16], x + side * (w / 4 + .015), y + height - .125, z, SLAB,
          'concrete', true, next);
        this.physics.tagPhaseDeck(slab);
        if (roof && b.facade) this.finishFacadeRoof(b, slab, y + height, side, next);
        if (b.facade) this.district.attachModel(slab, 'cityFloor', [w / 2 + .016, .258, d + .10],
          0, roof ? -.009 : 0, 0);
        top.push(next);
      }
      this.walls(b, y, level, height, deck);
      this.furnish(b, y, level);
      if (stories > 1) {
        this.stair(b, y, height, level, deck[1], top[1], roof);
      }
      deck = top;
    }

    if (stories === 1 && use === 'home') {
      for (const side of [-1, 1]) {
        const id = b.id + '.eave.' + side;
        this.physics.registerSupportNode(id, false, [[deck[Number(side === 1)]]]);
        this.district.part(name + ' eave', [w / 2, .32, d + .58], x + side * w / 4,
          floor + height + .16, z, TIMBER, 'wood', true, id);
      }
    }
    if (use === 'shop' || use === 'pilot' || use === 'warehouse' || b.facade) {
      // The identifying sign travels with the facade during collapse.
      const panel = [...this.physics.entities.values()].find((p) => p.label === name + ' lintel');
      if (panel) {
        const sign = this.district.makeSign(name.toUpperCase(),
          use === 'shop' ? 'COFFEE / MARKET' : use === 'pilot' ? 'HARBOR SERVICES' :
            use === 'warehouse' ? 'INDUSTRIAL ACCESS' : use === 'home' ? 'LARCH TERRACE' : 'MARKET SQUARE', w * .31);
        sign.position.z = .24;
        this.physics.attachDecorToEntity(panel, sign);
      }
    }
  }

  private finishFacadeRoof(b: DistrictBuilding, slab: SliceableEntity | null, y: number, side: number, support: string): void {
    const style = facadeStyle(b.facade);
    if (!style) return;
    const { name, x, z, width: w, depth: d } = b;
    const halfCenter = x + side * (w / 4 + .015);
    this.district.attachModel(slab, 'cityRoof', [w / 2 + .018, .006, d + .12], 0, .131, 0);
    const edging = support + '.edging';
    this.physics.registerSupportNode(edging, false, [[support]]);
    const equipment = support + '.equipment';
    this.physics.registerSupportNode(equipment, false, [[support]]);
    for (const face of [-1, 1]) {
      this.district.part(name + ' roof cornice', [w / 2 + .055, .34, .43], halfCenter, y + .04,
        z + face * (d / 2 + .08), FRAME, 'concrete', true, edging, style.trim, face > 0 ? 0 : Math.PI);
    }
    this.district.part(name + ' side cornice', [d, .34, .43], x + side * (w / 2 + .06),
      y + .04, z, FRAME, 'concrete', true, edging, style.trim, side * Math.PI / 2);
    this.district.part(name + ' ventilation unit', [1.44, .77, .82], halfCenter + side * .7, y + .40, z - d * .28,
      STEEL, 'metal', true, equipment, 'vent', side * Math.PI / 2);
    if (b.facade === 'union' || b.facade === 'larchBrick') {
      this.district.part(name + ' slate monitor', [w / 2 * .68, 1.32, 1.5], halfCenter, y + .66, z - .55,
        0x4b555e, 'concrete', true, equipment, 'citySlate', side === -1 ? Math.PI : 0);
    }
  }

  private walls(b: DistrictBuilding, y: number, level: number, height: number, deck: readonly string[]): void {
    const { name, x, z, width: w, depth: d, wall, use } = b;
    const usable = height - .25;
    const sideSpan = d - .46;
    const style = facadeStyle(b.facade);
    const wallModel = level === 0 ? style?.ground : style?.wall;
    for (const side of [-1, 1]) {
      const support = b.id + '.facade.' + level + '.' + side;
      this.physics.registerSupportNode(support, false, [[deck[Number(side === 1)]]]);
      const sideX = x + side * (w / 2 - .12);
      if (side === 1 && b.stories > 1) {
        // The outside stairs enter from alternate ends on successive floors.
        const exitSign = level % 2 ? -1 : 1;
        const end = z + exitSign * sideSpan / 2;
        const opening = 1.55;
        this.district.part(name + ' side wall', [sideSpan - opening, usable, .24], sideX,
          y + usable / 2, z - exitSign * opening / 2, wall, 'concrete', true, support, wallModel, Math.PI / 2);
        this.district.part(name + ' stair lintel', [.24, usable - 2.20, opening], sideX,
          y + (usable + 2.20) / 2, end - exitSign * opening / 2, FRAME, 'concrete', true, support);
      } else if (!buildWindowBays(this.district, b, level, sideSpan, usable, sideX, y, z, side * Math.PI / 2, support)) {
        this.district.part(name + ' side wall', [sideSpan, usable, .24], sideX,
          y + usable / 2, z, wall, 'concrete', true, support, wallModel, side * Math.PI / 2);
      }
      const bayX = x + side * w / 4;
      this.district.part(name + ' rear wall', [w / 2, usable, .23], bayX, y + usable / 2,
        z - d / 2 + .12, wall, 'concrete', true, support, wallModel, Math.PI);
      const face = z + d / 2 - .12;
      const balcony = use === 'home' && level > 0 && side < 0;
      if ((level === 0 && side < 0) || balcony) {
        const opening = use === 'warehouse' ? Math.min(4.6, w / 2 - 1.3) : 1.34;
        const margin = (w / 2 - opening) / 2;
        const doorHeight = use === 'warehouse' ? 3.50 : 2.22;
        for (const jamb of [-1, 1]) {
          this.district.part(name + ' entry wall', [margin, usable, .24], bayX + jamb * (opening + margin) / 2,
            y + usable / 2, face, wall, 'concrete', true, support, wallModel);
        }
        this.district.part(name + (balcony ? ' balcony lintel' : ' lintel'), [opening, usable - doorHeight, .24], bayX, y + (usable + doorHeight) / 2,
          face, FRAME, 'concrete', true, support, style?.trim);
        if (use !== 'warehouse') {
          const width = opening - .11;
          const door = this.district.part(name + (balcony ? ' balcony door' : ' door'), [width, doorHeight - .08, .085], bayX,
            y + doorHeight / 2, face, use === 'home' ? TIMBER : FRAME, 'wood', true, support, style?.door);
          if (door) this.doors.set(door.id, { kind: 'hinged', hinge: new THREE.Vector3(bayX - width / 2, y + doorHeight / 2, face),
            width });
        } else {
          const width = opening - .06;
          const closed = new THREE.Vector3(bayX, y + doorHeight / 2, face + .27);
          const door = this.district.part(name + ' cargo door', [width, doorHeight - .08, .10], closed.x, closed.y, closed.z,
            STEEL, 'metal', true, support, style?.door);
          if (door) this.doors.set(door.id, { kind: 'sliding', closed, openX: closed.x + opening + .14 });
          this.district.part(name + ' cargo guide', [opening * 2 + .2, .14, .22], bayX + (opening + .14) / 2,
            y + doorHeight + .05, closed.z, FRAME, 'metal', true, support);
        }
        if (balcony) this.buildBalcony(name, bayX, y, face, support);
      } else if (!buildWindowBays(this.district, b, level, w / 2, usable, bayX, y, face, 0, support)) {
        const windowY = use === 'warehouse' ? 2.18 : .78;
        const windowH = use === 'warehouse' ? 1.46 : 1.57;
        const windowW = Math.min(w / 2 - .9, use === 'home' ? 3.35 : 5.1);
        const jamb = (w / 2 - windowW) / 2;
        for (const hand of [-1, 1]) {
          this.district.part(name + ' window pier', [jamb, usable, .24],
            bayX + hand * (windowW + jamb) / 2, y + usable / 2, face, wall, 'concrete', true, support);
        }
        this.district.part(name + ' window sill', [windowW, windowY, .27], bayX, y + windowY / 2,
          face, FRAME, 'concrete', true, support);
        const above = usable - windowY - windowH;
        this.district.part(name + ' window header', [windowW, above, .24], bayX, y + usable - above / 2,
          face, wall, 'concrete', true, support);
        this.district.part(name + ' glass', [windowW - .014, windowH - .012, .065], bayX, y + windowY + windowH / 2,
          face, GLASS, 'concrete', true, support, undefined, 0, true);
      }
    }
  }

  private buildBalcony(name: string, x: number, y: number, face: number, facade: string): void {
    const deck = facade + '.balcony';
    const rails = deck + '.rails';
    // Meet the floor slab's overhang without intersecting its restore volume.
    const edge = face + .20;
    this.physics.registerSupportNode(deck, false, [[facade]]);
    this.physics.registerSupportNode(rails, false, [[deck]]);
    this.physics.tagPhaseDeck(this.district.part(name + ' balcony slab', [3.02, .19, 1.67], x,
      y - .095, edge + .835, SLAB, 'concrete', true, deck, 'cityFloor'));
    this.district.part(name + ' balcony rail', [3.02, .98, .13], x, y + .49, edge + 1.605,
      TIMBER, 'wood', true, rails, 'terraceRail');
    for (const side of [-1, 1]) {
      this.district.part(name + ' balcony rail', [1.53, .98, .13], x + side * 1.445, y + .49, edge + .765,
        TIMBER, 'wood', true, rails, 'terraceRail', Math.PI / 2);
    }
  }

  private stair(b: DistrictBuilding, y: number, height: number, level: number, base: string, top: string, roof: boolean): void {
    const id = b.id + '.stair.' + level;
    const edge = b.x + b.width / 2;
    const x = edge + .82 + (level % 2) * 1.66;
    const sign = level % 2 ? -1 : 1;
    const span = b.depth - 3.15;
    const steps = Math.ceil(height / .235);
    const tread = span / steps;
    this.physics.registerSupportNode(id, false, [[base, top]]);
    const center = new THREE.Vector3(x, y + height / 2, b.z);
    const pieces: { size: readonly [number, number, number]; offset: THREE.Vector3; rotation?: THREE.Quaternion }[] =
      Array.from({ length: steps }, (_, i) => ({
      size: [1.65, .18, tread + .035] as const,
      offset: new THREE.Vector3(0, (i + 1) * height / steps - .09 - height / 2, sign * (span / 2 - (i + .5) * tread)),
    }));
    if (b.facade) {
      const railX = .76;
      const angle = Math.atan2(height, span) * sign;
      const railRotation = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), angle);
      pieces.push({ size: [.085, .08, Math.hypot(height, span)], offset: new THREE.Vector3(railX, .96, 0),
        rotation: railRotation });
      for (let i = 1; i < steps; i += 3) {
        const step = pieces[i].offset;
        pieces.push({ size: [.064, .91, .064], offset: new THREE.Vector3(railX, step.y + .535, step.z) });
      }
    }
    this.district.compoundPart(b.name + ' stair flight', center, pieces, STEEL, 'metal', id);
    const end = b.depth / 2 - .80;
    this.physics.tagPhaseDeck(this.district.part(b.name + ' stair landing', [3.31, .24, 1.60], edge + 1.65,
      y + height - .12, b.z - sign * end, STEEL, 'metal', true, id));
    if (level === 0) {
      this.district.part(b.name + ' stair landing', [1.65, .23, 1.60], x, y - .115, b.z + sign * end,
        STEEL, 'metal', true, id);
    }
    if (roof) {
      this.district.part(b.name + ' roof parapet', [b.width, .46, .24], b.x, y + height + .23,
        b.z + b.depth / 2, FRAME, 'concrete', true, id);
    }
  }

  private furnish(b: DistrictBuilding, y: number, level: number): void {
    const { x, z, name } = b;
    if (b.use === 'warehouse') {
      for (const [dx, dz] of [[-3.2,-3.5],[-2.1,-3.5],[-1,-3.5],[.1,-3.5],[5,0],[5,2.1]]) {
        this.district.part(name + ' cargo', [.89, .86, .83], x + dx, y + .45, z + dz, TIMBER,
          'wood', false, undefined, 'crate', dz * .12);
      }
      for (const dx of [-b.width / 2 + 2.35, b.width / 2 - 2.35]) {
        this.district.part(name + ' shelving', [2.20, 1.78, .61], x + dx, y + .90, z - b.depth / 2 + .66,
          STEEL, 'metal', false, undefined, 'bookcase', Math.PI);
      }
      const workbench = b.id + '.workbench';
      this.physics.registerSupportNode(workbench, false, [[b.id + '.foundation']]);
      this.district.part(name + ' workshop bench', [2.45, .95, .83], x + b.width / 2 - .89, y + .48, z + .2,
        STEEL, 'metal', true, workbench, 'desk', Math.PI / 2);
      if (b.facade === 'workshop') {
        this.district.part(name + ' compressor', [1.32, 1.04, .92], x + b.width / 2 - .73, y + .53, z - 2.25,
          STEEL, 'metal', true, workbench, 'vent', Math.PI / 2);
      }
      this.prop('tire', x + 4, z - 3, y, .5);
      return;
    }
    this.district.part(name + ' chair', [.69, 1, .70], x + b.width / 4, y + .51, z + b.depth / 2 - 1.7,
      TIMBER, 'wood', false, undefined, 'chair', Math.PI);
    if (b.use === 'home' || b.use === 'shop') {
      this.prop('sofa', x - 2.8, z - 2.65, y);
      this.prop('coffeeTable', x - 2.5, z - 1.45, y);
      if (b.use === 'home') {
        const anchor = level === 0 ? b.id + '.foundation' : b.id + '.deck.' + level + '.-1';
        const partition = b.id + '.interior.' + level;
        this.physics.registerSupportNode(partition, false, [[anchor]]);
        this.district.part(name + ' room divider', [.14, 2.62, b.depth * .46], x - .8, y + 1.31,
          z - b.depth * .255, 0xdfccb0, 'wood', true, partition);
      } else {
        this.prop('bookcase', x - 4.9, z + .05, y, Math.PI * .5);
        if (level === 0 && b.facade === 'market') {
          this.district.part('Arcade sales counter', [2.65, 1.06, .71], x + 3.75, y + .54, z + .55,
            TIMBER, 'wood', false, undefined, 'desk');
          const tileSupport = b.id + '.floor-finish';
          this.physics.registerSupportNode(tileSupport, false, [[b.id + '.foundation']]);
          this.district.part('Arcade terrazzo', [b.width - .24, .026, b.depth - .25], x, y + .010, z,
            0xa59a8e, 'concrete', true, tileSupport, 'cityFloor');
        }
      }
    } else {
      this.district.part(name + ' desk', [1.45, .8, .67], x - 2.4, y + .41, z - 1.6,
        TIMBER, 'wood', false, undefined, 'desk');
      if (b.use === 'office' && b.width > 10) {
        this.district.part(name + ' meeting table', [1.9, .76, .88], x + 2.5, y + .39, z - 1.8,
          TIMBER, 'wood', false, undefined, 'coffeeTable');
      }
    }
    this.prop('bookcase', x + 1.65, z - b.depth * .41, y);
    this.prop('houseplant', x - b.width / 2 + .7, z + (level % 2 ? -1 : 1) * .92, y);
  }

  private bridge(name: string, x: number, z: number, length: number, depth: number): void {
    for (const side of [-1, 1]) {
      const px = x + side * length * .31;
      const datum = getTerrainHeight(px, z);
      const height = 1.99 - datum;
      const id = name + '.pier.' + side;
      this.physics.registerSupportNode(id, true);
      if (height > .25) {
        this.district.part(name + ' support pier', [1.40, height + .24, depth * .65], px,
          1.99 - height / 2, z, SLAB, 'concrete', true, id);
      } else {
        this.district.part(name + ' abutment', [1.40, .60, depth * .65], px, 1.7, z, SLAB, 'concrete', true, id);
      }
      const deck = name + '.deck.' + side;
      this.physics.registerSupportNode(deck, false, [[id]]);
      const rails = deck + '.rails';
      this.physics.registerSupportNode(rails, false, [[deck]]);
      const dx = x + side * length / 4;
      const surface = 2.31;
      this.physics.tagPhaseDeck(this.district.part(name + ' bridge deck', [length / 2, .47, depth],
        dx, surface - .235, z, SLAB, 'concrete', true, deck));
      for (const rail of [-1, 1]) this.district.part(name + ' rail', [length / 2, .46, .16],
        dx, surface + .34, z + rail * (depth / 2 - .16), FRAME, 'metal', true, rails);
    }
  }

  private woodland(): void {
    for (let j = 0; j < 5; j++) for (let i = 0; i < 6; i++) {
      const seed = i * 14.5 + j * 5.6;
      const x = -180 + i * 10.2 + Math.sin(seed) * 3;
      const z = 108 + j * 13.8 + Math.cos(seed) * 3;
      if (this.onTrail(x, z) || waterAt(x, z)) continue;
      const h = 4 + (1 + Math.sin(seed)) * 2.15;
      this.district.part('Beacon cedar', [h * .75, h, h * .72], x, getTerrainHeight(x, z) + h / 2 - .18, z,
        0x567555, 'wood', true, undefined, 'tree', seed);
    }
    for (let i = 0; i < 15; i++) {
      const angle = i * 2.39996;
      const rockX = i < 9 ? -184 + Math.sin(angle) * (6 + i * 1.9) : MILL_POND.x + Math.sin(angle) * 22;
      const rockZ = i < 9 ? -123 + Math.cos(angle) * (6 + i * 1.9) : MILL_POND.z + Math.cos(angle) * 18;
      const radius = .56 + (i % 4) * .27;
      const rock = this.physics.spawnSliceable(createBoulderPoly(radius, MaterialId.COBBLESTONE, i + 242), 'concrete',
        new THREE.Vector3(rockX, getTerrainHeight(rockX, rockZ) + radius * .73, rockZ), new THREE.Quaternion(),
        undefined, undefined, false, false, undefined, 'Slate boulder');
      if (rock) this.physics.markAuthored(rock, 'breakwater', MaterialId.COBBLESTONE);
    }
  }

  public doorInReach(origin: THREE.Vector3, direction: THREE.Vector3, eye: THREE.Vector3,
    player: RAPIER.Collider): SliceableEntity | undefined {
    const hit = this.physics.world.castRay(new RAPIER.Ray(origin, direction), origin.distanceTo(eye) + 3.2,
      true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, player);
    if (!hit) return;
    const entity = this.physics.getEntityByCollider(hit.collider);
    if (!entity?.isFixed || entity.isFragment || !this.doors.has(entity.id)) return;
    const delta = origin.clone().addScaledVector(direction, hit.timeOfImpact + .02).sub(eye);
    if (delta.lengthSq() > 3.05 * 3.05) return;
    const near = this.physics.world.castRay(new RAPIER.Ray(eye, delta.clone().normalize()), delta.length(), true,
      RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, player);
    return near && this.physics.getEntityByCollider(near.collider) === entity ? entity : undefined;
  }

  public doorAction(entity: SliceableEntity): string {
    const door = this.doors.get(entity.id);
    if (!door || !entity.isFixed || entity.isFragment || this.physics.entities.get(entity.id) !== entity) return 'Door is unavailable';
    if (entity.temporallyFrozen) return 'Door is frozen';
    const collider = entity.colliders[0];
    if (door.kind === 'sliding') {
      const opening = Math.abs(entity.currPos.x - door.closed.x) < .1;
      const position = door.closed.clone();
      if (opening) position.x = door.openX;
      const delta = position.clone().sub(entity.currPos);
      const block = this.physics.world.castShape(collider.translation(), collider.rotation(), delta, collider.shape,
        .002, 1, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, collider, entity.body);
      if (block) return 'Cargo door is blocked';
      this.moveDoor(entity, position, new THREE.Quaternion());
      return opening ? 'Cargo door opened' : 'Cargo door closed';
    }
    const currentAngle = Math.atan2(-2 * entity.currQuat.y * entity.currQuat.w,
      1 - 2 * entity.currQuat.y * entity.currQuat.y);
    const next = Math.abs(currentAngle) > .7 ? 0 : Math.PI * .53;
    const rotation = new THREE.Quaternion();
    const position = new THREE.Vector3();
    for (let i = 1; i <= 10; i++) {
      const angle = THREE.MathUtils.lerp(currentAngle, next, i / 10);
      rotation.setFromAxisAngle(UP, -angle);
      position.set(door.width / 2, 0, 0).applyQuaternion(rotation).add(door.hinge);
      const blocked = this.physics.world.intersectionWithShape(position, rotation, collider.shape,
        RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, collider, entity.body);
      if (blocked) return 'Door is blocked';
    }
    this.moveDoor(entity, position, rotation);
    return next ? 'Door opened' : 'Door closed';
  }

  private moveDoor(entity: SliceableEntity, position: THREE.Vector3, rotation: THREE.Quaternion): void {
    entity.body.setTranslation(position, true);
    entity.body.setRotation(rotation, true);
    entity.currPos.copy(position);
    entity.currQuat.copy(rotation);
    this.physics.syncEntityInterpolation(entity);
    this.physics.topologyVersion++;
    this.physics.refreshSceneQueries();
  }
}
