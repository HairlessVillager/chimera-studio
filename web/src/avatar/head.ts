/**
 * The head in the corner of the piano roll: upstream's 3D head (`ui/render/anatomy3d.ts`) drawn
 * small, with the voice's articulators and its eyes following the pointer.
 *
 * The articulation comes from the voice while it plays (the preview worklet sends its pose), and
 * from the plan (or a finished render) at the playhead when it doesn't. The camera is upstream's
 * "home" three-quarter view, a little round from the front, where the head's cross-sections would
 * pile into one bright bar down the middle, moved down to the eyes' height: the corner portrait
 * should look the head in the face, not down on its crown. The head is drawn on black and screened
 * onto the roll (see style.css): the panel between its lines takes the roll's colour.
 */
import * as THREE from "three";
import { Anatomy3D, REST_ARTIC } from "../../../chimera-vocal-synth/src/ui/render/anatomy3d.ts";
import { VoiceModel } from "../../../chimera-vocal-synth/src/ui/analysis.ts";
import { bodyPoint } from "../../../chimera-vocal-synth/src/ui/render/profile.ts";
import type { ViewFlags } from "../../../chimera-vocal-synth/src/ui/render/anatomy.ts";
import type { HumanArtic } from "../../../chimera-vocal-synth/src/wasm/types.ts";

/** what the head shows: where the voice is, what it is doing, and what the plan has it do */
export interface HeadHost {
  /** the body mix the voice is built with (the head's proportions follow it) */
  body(): { female: number; child: number };
  /** song time (s) under the playhead */
  playhead(): number;
  /** the voice's live articulation while it plays (17 values in the engine's order), if any */
  live(): ArrayLike<number> | null;
  /** the plan's or the last render's articulation at this song time, if any */
  sample(seconds: number): ArrayLike<number> | null;
}

/** The head is drawn alone: no telemetry is available on the main thread, so no airflow, pressure
 *  or caliper layers (they need the live engine's arrays). The articulators and the face still move. */
const VIEW: ViewFlags = { pressure: false, particles: false, grid: false, calipers: false };
/** how far the camera is turned round from upstream's home view (radians) */
const BASE = 0.22;
/** the eyes' height in the head's template (cm, up from the glottis): upstream's `eyeC` in
 *  profile.ts, and where the 3D eyes sit. The camera is put level with it, not on upstream's
 *  home view, which looks down on the crown. */
const EYE = 15.4;
/** how much taller than the head-and-neck outline the frame is: just room for the head's turn */
const FIT = 1.1;
/** how long the articulation takes to reach a new target (s) */
const ARTIC_TAU = 0.035;
/** how far the eyes turn after the pointer, at the window's edges (radians) */
const LOOK_YAW = 0.9;
const LOOK_PITCH = 0.55;
/** how far the head itself turns after the pointer (radians): the yaw reads as looking; the
 *  pitch stays tiny because the frame is tight and the eyes carry the vertical gaze */
const TURN_YAW = 0.22;
const TURN_PITCH = 0.04;
/** how long the head takes to turn (s) */
const TURN_TAU = 0.16;

const KEYS = Object.keys(REST_ARTIC) as (keyof HumanArtic)[];
const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));
const toArtic = (v: HumanArtic | ArrayLike<number>): HumanArtic =>
  ArrayBuffer.isView(v) || Array.isArray(v) ? VoiceModel.articFromArray(v as ArrayLike<number>) : (v as HumanArtic);
/** where the eyes look, in the head's own frame: yaw towards its right, pitch up */
type Look = { pitch: number; yaw: number };
/** upstream's `Gaze`, which only takes a target through this call */
type Gaze = { update(clock: number, dt: number, at?: Look): void };

export class Head {
  private readonly gl: THREE.WebGLRenderer;
  private readonly view = new Anatomy3D();
  private readonly camera = this.view.camera;
  private model: VoiceModel;
  private body: string;
  private readonly artic: HumanArtic = { ...REST_ARTIC };
  private readonly canvas: HTMLCanvasElement;
  private readonly host: HeadHost;
  private readonly observer: ResizeObserver;
  private readonly look: Look = { pitch: 0, yaw: 0 };
  private turnYaw = 0;
  private turnNod = 0;
  private wantTurnYaw = 0;
  private wantTurnNod = 0;
  private width = 1;
  private height = 1;
  private dpr = 1;
  private drawn = performance.now();
  private painted = false;
  private failed = false;

  constructor(canvas: HTMLCanvasElement, host: HeadHost) {
    this.canvas = canvas;
    this.host = host;
    // the context is made here, not by three: three logs a console error when it cannot, and a
    // browser with WebGL turned off should lose only the head, quietly
    const context = canvas.getContext("webgl2", { antialias: true, alpha: false, powerPreference: "low-power" });
    if (!context) throw new Error("this browser has no WebGL 2");
    this.gl = new THREE.WebGLRenderer({
      canvas,
      context: context as WebGLRenderingContext,
      antialias: true,
      alpha: false,
      powerPreference: "low-power",
    });
    // the palette's sRGB values go straight through, as on the 2D screens
    this.gl.outputColorSpace = THREE.LinearSRGBColorSpace;
    this.gl.setClearColor(0x000000, 1);
    const body = host.body();
    this.body = `${body.female},${body.child}`;
    this.model = new VoiceModel({ female: body.female, child: body.child }, 48000);
    this.view.centred = true;
    // it sits at the roll's right edge: turn it to face the music
    this.view.facing = -1;
    // Upstream's head only aims its eyes at the camera (or lets them wander). With `gazeAtCamera`
    // off it calls `gaze.update(clock, dt)` with no target; wrap that one method to pass the
    // pointer's. (The field is private, so this is the one place the Studio reaches into the head's
    // fields rather than its public API.)
    const gaze = (this.view as unknown as { gaze?: Gaze }).gaze;
    if (gaze) {
      const update = gaze.update.bind(gaze);
      gaze.update = (clock, dt, at) => update(clock, dt, at ?? this.look);
      // what the browser test checks: an upstream rename would quietly bring the old wander back
      canvas.dataset.gaze = "pointer";
    } else {
      // an upstream head without that field: keep the eyes alive, looking at the camera
      this.view.gazeAtCamera = true;
      canvas.dataset.gaze = "camera";
      console.warn("the head's gaze target is not available (upstream changed)");
    }
    this.observer = new ResizeObserver(() => this.fit());
    this.observer.observe(canvas);
    window.addEventListener("pointermove", this.onPointer, { passive: true });
    window.addEventListener("blur", this.rest);
    this.fit();
  }

  /** one frame: articulation, camera, and the draw. `now` is a rAF timestamp. */
  frame(now: number): void {
    if (this.failed) return;
    // a corner portrait does not need a 144 Hz display's worth of frames
    if (now - this.drawn < 15) return;
    if (document.hidden) {
      this.drawn = now;
      return;
    }
    const dt = clamp((now - this.drawn) / 1000, 0, 0.1);
    this.drawn = now;
    try {
      // the size follows its box (ResizeObserver); only a zoom change needs a second look
      if (Math.min(2, window.devicePixelRatio || 1) !== this.dpr) this.fit();
      this.syncBody();
      const live = this.host.live();
      const target = toArtic(live ?? this.host.sample(this.host.playhead()) ?? REST_ARTIC);
      const k = 1 - Math.exp(-dt / ARTIC_TAU);
      for (const key of KEYS) this.artic[key] += (target[key] - this.artic[key]) * k;
      this.aim();
      const turn = 1 - Math.exp(-dt / TURN_TAU);
      this.turnYaw += (this.wantTurnYaw - this.turnYaw) * turn;
      this.turnNod += (this.wantTurnNod - this.turnNod) * turn;
      const frame = this.model.frame(this.artic);
      this.view.face.update(null, dt);
      this.view.update(this.model, frame, this.artic, null, VIEW, dt);
      this.turnHead();
      this.gl.render(this.view.scene, this.camera);
      if (!this.painted) {
        this.painted = true;
        this.canvas.closest(".head")?.classList.add("ready");
      }
    } catch (error) {
      this.fail(error);
    }
  }

  private fail(error: unknown): void {
    if (this.failed) return;
    this.failed = true;
    console.error("the head could not be drawn:", error);
    this.canvas.closest(".head")?.classList.add("failed");
  }

  /** the pointer anywhere in the window: the eyes look at it, as far as they turn */
  private readonly onPointer = (e: PointerEvent): void => {
    if (e.pointerType === "touch") return;
    const nx = clamp((e.clientX / Math.max(1, window.innerWidth)) * 2 - 1, -1, 1);
    const ny = clamp((e.clientY / Math.max(1, window.innerHeight)) * 2 - 1, -1, 1);
    // the head faces left, and a positive gaze yaw is towards its right, which is screen-left
    this.look.yaw = -nx * LOOK_YAW;
    this.look.pitch = -ny * LOOK_PITCH;
    // the face turns the other way round y: towards the pointer, not away from it
    this.wantTurnYaw = nx * TURN_YAW;
    this.wantTurnNod = -ny * TURN_PITCH;
  };

  private readonly rest = (): void => {
    this.look.yaw = 0;
    this.look.pitch = 0;
    this.wantTurnYaw = 0;
    this.wantTurnNod = 0;
  };

  /** the body changed: a new head, fitted to it (the old one is freed in the engine) */
  private syncBody(): void {
    const body = this.host.body();
    const key = `${body.female},${body.child}`;
    if (key === this.body) return;
    this.body = key;
    const old = this.model;
    this.model = new VoiceModel({ female: body.female, child: body.child }, 48000);
    this.view.resetMotion();
    old.dispose();
  }

  /** camera: upstream's home view turned round from the front, level with the eyes */
  private aim(): void {
    const { target, home } = this.view.poses(this.model);
    // fit the whole head and neck, not upstream's 15 cm head: the crown and the neck both stay
    // inside the box, with room for the nods
    const head = this.view.headShape(this.model);
    const focal = 2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2);
    const spherical = new THREE.Spherical().setFromVector3(home.clone().sub(target));
    spherical.radius = (FIT * (head.y1 - head.y0)) / focal;
    spherical.theta += BASE;
    // upstream's home view is 11.5° above the middle of the head, so it looks down on the crown.
    // The camera is put at the eyes' height instead, still aimed at the middle so the head and the
    // neck keep the frame they fit; it looks down a few degrees at the middle, five at most.
    const eye = bodyPoint(this.model)(0, EYE).y;
    spherical.phi = Math.PI / 2 - Math.asin(clamp((eye - target.y) / spherical.radius, -0.9, 0.9));
    this.camera.position.copy(target).add(new THREE.Vector3().setFromSpherical(spherical));
    this.camera.lookAt(target);
    this.camera.updateMatrixWorld();
  }

  /** turn the whole head (the eyes are already aimed) a little after the pointer, around its
   *  pivot: upstream sets the head group's transform every frame, so this adds to it afterwards */
  private turnHead(): void {
    if (Math.abs(this.turnYaw) < 1e-4 && Math.abs(this.turnNod) < 1e-4) return;
    const group = this.view.headGroup;
    const pivot = this.view.pivot(this.model);
    const turn = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, this.turnYaw, this.turnNod));
    group.quaternion.multiply(turn);
    group.position.copy(pivot).sub(pivot.clone().applyQuaternion(group.quaternion));
    group.updateMatrixWorld(true);
  }

  /** the canvas's CSS size (the head's line widths are in CSS px) */
  private fit(): void {
    const box = this.canvas.getBoundingClientRect();
    const width = Math.max(1, box.width), height = Math.max(1, box.height);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (width === this.width && height === this.height && dpr === this.dpr) return;
    this.width = width;
    this.height = height;
    this.dpr = dpr;
    this.gl.setPixelRatio(dpr);
    this.gl.setSize(width, height, false);
    this.view.resize(width, height);
  }
}
