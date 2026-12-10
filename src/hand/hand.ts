/** The tutor's drawing hand: the habits that stay the same for one tutor across a
 * whole class, the seeded randomness every mark draws from, and the one table of
 * sizes the hand model is tuned with.
 *
 * Nothing here touches the DOM or the clock. A `Hand` is derived from a string
 * (the class's voice id), so the same tutor always draws the same way, and each
 * mark gets its own seed from its id and the hand, so a mark redraws identically
 * on resize and replay while no two marks come out the same. */
import { fnv1a } from "../hash";

/** Every size the hand model uses, in one place for the by-eye tuning pass.
 *
 * Lengths are CSS pixels at `scale` 1 and are multiplied by the caller's scale;
 * times are milliseconds; angles are degrees here and radians once on a `Hand`.
 *
 * Each entry is marked:
 * - RESEARCH: a number or formula taken from the literature the model was agreed
 *   from (it may still be a published design default rather than a measurement).
 * - GUESS: a starting value nobody measured. Tune these by eye in the hand lab. */
export const HAND = {
  /** Habits fixed per tutor. */
  habit: {
    /** RESEARCH: share of Latin-script writers who draw circles counter-clockwise
     * (86% of about 50,000 US Quick, Draw! circles). */
    counterClockwiseShare: 0.86,
    /** RESEARCH: counter-clockwise circles start at 11 to 12 o'clock (Taguchi 2010). */
    startClockCounterClockwise: 11.5,
    /** RESEARCH: clockwise circles start at 6 to 7 o'clock (Taguchi 2010). */
    startClockClockwise: 6.5,
    /** GUESS: how far one hand's usual start sits from that centre, in hours. */
    startClockSpread: 0.6,
    /** GUESS: how far one mark's start strays from the hand's usual start, in hours. */
    startClockPerMark: 0.35,
    /** GUESS: whole-mark tilt, degrees, either way. */
    tiltDegrees: [1, 3],
    /** GUESS: how much a circle is stretched along the hand's own axis. That faster
     * circles are less round along a stable personal axis is RESEARCH (Pfann 2002);
     * the 3 to 5% is not. */
    axisScale: [0.03, 0.05],
    /** GUESS: direction of that axis, degrees above the horizontal. */
    axisAngleDegrees: [20, 70],
    /** GUESS: duration multiplier of the hand (above 1 is a slower hand). */
    tempo: [0.85, 1.2],
    /** GUESS: slope of underlines and strike-throughs, degrees. */
    underlineSlantDegrees: [0.4, 1.4],
    /** GUESS: share of hands whose underlines rise to the right. */
    risingShare: 0.65,
    /** GUESS: share of hands that draw a box in one continuous stroke, not four. */
    continuousBoxShare: 0.4,
    /** GUESS: share of hands that draw an arrowhead outwards from the tip. */
    headFromTipShare: 0.6,
    /** GUESS: overall steadiness of the hand, multiplying every wander size. */
    roughness: [0.85, 1.2],
    /** GUESS: resting pen pressure, 0 to 1. That a writer's pressure pattern is a
     * repeatable personal trait is RESEARCH (Schomaker and Plamondon 1990). */
    pressureBase: [0.46, 0.58],
    /** GUESS: how strongly slow movement thickens the line. Kept small: measured
     * pressure follows speed only weakly (correlation about -0.2, Schomaker and
     * Plamondon 1990), so speed must explain a minority of the pattern. */
    pressureSpeedGain: [0.1, 0.15],
    /** GUESS: the hand's own slow pressure pattern along a stroke, which does not
     * depend on speed: the size of its main swing (in pressure, 0 to 1), how
     * many times it swings over one stroke, and how much smaller its second
     * component is. That a writer has such a planned, repeatable pattern is
     * RESEARCH (Schomaker and Plamondon 1990); its size is not. */
    pressureSwing: [0.1, 0.15],
    pressureSwingCycles: [0.5, 2],
    pressureSecondShare: 0.5,
    /** GUESS: how much one mark's pattern strays from the hand's: its size
     * (either way, as a share) and its phase (radians, either way). */
    pressureSwingPerMark: 0.2,
    pressurePhasePerMark: 0.5,
    /** GUESS: stroke length, pixels, at which the pattern is at full size.
     * Shorter strokes keep a nearly constant width, which is RESEARCH as an
     * observation (AlMeraj 2009). */
    pressureSwingLength: 150,
    /** GUESS: how much the pressure leans toward the end (positive) or the start
     * (negative) of a stroke. */
    pressureLean: [-0.12, 0.12],
  },

  /** Straight strokes. */
  line: {
    /** RESEARCH: the most a sketched line bows sideways, as a share of its length
     * (the published renderer default of Wood et al. 2012, length / 200). A
     * bound, not a typical size: a line's bow is drawn inside it. */
    bowFraction: 0.005,
    /** GUESS: ceiling on the total sideways deviation (the bow and the slower
     * wander together), as a share of length. */
    bowCap: 0.0075,
    /** GUESS: ceilings on the same deviation in pixels. A share of the length
     * alone lets a long line stray by many pixels: an underline sits 2 px
     * under its words, so a line drawn along text (underline, strike,
     * highlight) keeps the tight one and a free line (an arrow's shaft, a
     * side of a box) the loose one. */
    bowCapTextPx: 2.2,
    bowCapFreePx: 4,
    /** GUESS: size of each slow wander component beside the bow, share of length. */
    wanderFraction: 0.0015,
    /** GUESS: stroke lengths above which a second and a third wander component are
     * added. That longer lines wander more is RESEARCH (AlMeraj 2009). */
    wanderLengths: [150, 400],
    /** GUESS: how far a stroke's ends miss along the stroke, share of length. That
     * the scatter is longer along the movement than across it is RESEARCH (Gordon
     * 1994). */
    endAlongFraction: 0.012,
    /** GUESS: how far the ends miss across the stroke, share of length. */
    endAcrossFraction: 0.004,
    /** GUESS: ceilings on those two misses, pixels. */
    endAlongCap: 4,
    endAcrossCap: 1.5,
    /** GUESS: the most an underline's slant may lift or drop one end, pixels, so a
     * long underline never cuts into the words it sits under. */
    slantRiseCap: 3,
    /** GUESS: how much of the hand's slant a strike-through and a highlighter
     * swipe keep. */
    strikeSlant: 1,
    highlightSlant: 0.3,
  },

  /** Closed shapes drawn as one loop. */
  loop: {
    /** GUESS: where the stroke ends relative to where it began, as a share of the
     * perimeter: negative leaves a gap, positive overlaps the start. */
    closure: [-0.04, 0.12],
    /** GUESS: the most common closure for a hand with no overshoot habit; the
     * habit moves it by up to `closureHabitShift` either way. */
    closureMode: 0.045,
    closureHabitShift: 0.025,
    /** GUESS: size of each slow radius wander component, share of the radius. */
    radiusWander: 0.018,
    /** GUESS: ceiling on the radius wander, share of the radius. */
    radiusWanderCap: 0.05,
    /** GUESS: how many times the radius wander swings over one loop. Never a whole
     * number of swings, so the end misses the start. */
    wanderCycles: [0.6, 2.2],
    /** GUESS: the last share of the perimeter over which the arc flattens and
     * leaves the shape as a tail. The flattening and the outside tail are RESEARCH
     * as an observation (Wood et al. 2012), with no size given. */
    tailSpan: 0.1,
    /** GUESS: how far the tail ends from the shape, share of the radius. */
    tailReach: [0.04, 0.1],
    /** GUESS: the most a tilt may move a wide shape's far end, pixels. */
    tiltShiftCap: 3,
  },

  /** Boxes, brackets and other strokes with corners. */
  corner: {
    /** GUESS: rounding radius of a corner drawn without lifting the pen, as a
     * share of the shorter side beside it, with floor and ceiling in pixels. */
    radiusFraction: 0.08,
    radiusRange: [1.5, 5],
    /** GUESS: how far a side drawn as its own stroke runs past its corner for a
     * hand that fully overshoots, pixels (a rounding hand stops this far short
     * by a third as much). */
    overshoot: 2.5,
    /** GUESS: how far each corner of a box sits from its true place, either way,
     * as a share of the longer side, with a floor and a ceiling in pixels. The
     * floor matters: a box round one line of text is short, and a share of its
     * short side is a fraction of a pixel, which draws a perfect rectangle. */
    scatterFraction: 0.006,
    scatterRange: [0.8, 2.5],
    /** GUESS: how far a box drawn in one stroke stops short of (negative) or runs
     * past (positive) its first corner, pixels. */
    closure: [-2, 5],
    /** GUESS: arm length of a bracket built from a box, share of its height, with
     * floor and ceiling in pixels. */
    bracketArmFraction: 0.12,
    bracketArmRange: [4, 10],
    /** GUESS: how far each point of a bracket sits from its true place, either
     * way, pixels (not a share: a bracket's arms are only a few pixels long),
     * and how much each arm's length strays, either way. */
    bracketScatter: 0.8,
    bracketArmSpread: 0.15,
  },

  /** Arrowheads: two short quick strokes, never a triangle. */
  arrow: {
    /** GUESS: barb length as a share of the shaft, with floor and ceiling in
     * pixels and a floor in stroke widths. */
    headFraction: 0.16,
    headRange: [8, 16],
    headMinWidths: 3.5,
    /** GUESS: angle of each barb off the shaft, degrees, and how far each of the
     * two strays from it on its own. */
    barbDegrees: 28,
    barbSpreadDegrees: 7,
    /** GUESS: how much the two barbs' lengths differ, either way. */
    barbLengthSpread: 0.15,
    /** GUESS: how far a barb misses the arrow's tip, pixels. */
    tipMiss: 1.2,
  },

  /** Timing. */
  time: {
    /** RESEARCH: speed along a curve is proportional to curvature to the power
     * minus one third (Lacquaniti, Terzuolo and Viviani 1983). Used as a stylistic
     * default: it weakens for large figures (Schaal and Sternad 2001). */
    powerLawExponent: 1 / 3,
    /** RESEARCH that duration grows far more slowly than size (isochrony); the
     * exponent itself is a GUESS inside the reported 0.2 to 0.4. */
    sizeExponent: 0.25,
    /** GUESS: length the base durations are quoted at, pixels. */
    referenceLength: 100,
    /** GUESS: time for a straight stroke of the reference length (a short
     * underline is about 250 ms). */
    lineMs: 250,
    /** GUESS: time for a curved stroke of the reference length (a large circle of
     * about 500 px round comes to 600 to 900 ms). */
    curveMs: 480,
    /** GUESS: time added for each corner turned without lifting the pen. */
    cornerMs: 60,
    /** GUESS: a highlighter swipe is this much slower than a pen line. */
    markerSlowdown: 1.3,
    /** GUESS: how much one mark's duration strays from the hand's usual, either way. */
    durationSpread: 0.06,
    /** GUESS: shortest stroke, so a dot still takes a moment. */
    minStrokeMs: 60,
    /** GUESS: pen-up time between two strokes of one mark. */
    penUpMs: [80, 150],
    /** GUESS: pen-up time between two sides of one shape drawn side by side (a
     * box in four strokes, a bracket in three): the pen only hops to the next
     * corner. */
    sidePenUpMs: [40, 70],
    /** GUESS: the longest a shape drawn side by side may take from first
     * pen-down to last pen-up, for a hand of tempo 1. Its sides are timed as
     * one movement inside this, so a box never trails the sentence it marks. */
    shapeMaxMs: 900,
    /** GUESS: share of a curved stroke over which the pen gets up to speed and
     * comes back to rest, and the slowest it is treated as moving there. */
    rampShare: 0.12,
    rampFloor: 0.08,
    /** GUESS: the straightest a curved stroke is treated as for the power law, as
     * a radius in stroke lengths (keeps a dead-straight stretch from being
     * infinitely fast). Large, so the flat sides of a wide loop still follow
     * the law. */
    straightRadius: 4,
    /** GUESS: the same for a stroke with corners, whose sides really are
     * straight: small, or the pen would all but stop at every corner. */
    corneredStraightRadius: 0.5,
    /** GUESS: on a stroke with corners, the share of a side's top speed the pen
     * keeps as it enters and leaves the side (the corner's own curvature slows
     * it further). Each side is one movement with a bell-shaped speed, and a
     * short side never reaches the speed of a long one, which is RESEARCH
     * (Sezgin 2001). */
    sideEntrySpeed: 0.45,
    /** GUESS: spacing of the timed pen samples (about 120 per second). */
    sampleMs: 8,
    /** GUESS: speed at which a stroke is neither rougher nor smoother than the
     * bare numbers above, pixels per millisecond, and the range the roughness may
     * be multiplied by. That scatter grows with speed is RESEARCH (Schmidt 1979). */
    referenceSpeed: 0.4,
    speedRoughness: [0.6, 1.6],
  },

  /** Handwriting (src/hand/write.ts): words the tutor writes, letter by
   * letter, as neat print: the single-stroke Hershey Simplex alphabet, its
   * Latin letters, digits and signs set closer and narrower
   * (src/hand/print.ts), with a few redrawn. The tutor always writes in
   * English, so these numbers are tuned for Latin print. */
  write: {
    /** The font's own measure: its capitals are 21 units tall (-12 to 9),
     * its small letters 14 (-5 to 9). Tuned by eye (2026-12-09): so many
     * units to one pixel of font size, which makes a small letter 0.58 of
     * the font size tall and a capital 0.88. A thin pen line reads smaller
     * than typed text of the same height, so handwriting is written a
     * little larger than the page's text (at 30 its small letters were
     * smaller than the page's and hard to read). */
    unitsPerPx: 24,
    /** Tuned by eye: the room each side of a letter's ink, in the font's
     * units, so two letters' lines stand 2 * bearing apart (the font's own
     * spacing left 6 to 8, and its words fell apart into letters). */
    bearing: 2.75,
    /** Tuned by eye: the width of a word space, in the font's units (the
     * font's own is 16). With the letters' own gaps it is three times the
     * gap between two letters, so words stand clearly apart. */
    space: 12,
    /** Tuned by eye: how much narrower than the font's the letters and
     * digits are written: the font's round letters are as wide as they are
     * tall, wider than a neat hand prints them. */
    condense: 0.88,
    /** The font's own measure: the highest and lowest any letter reaches,
     * in its units (brackets and descenders), which a line of writing
     * leaves room for. */
    top: -16,
    bottom: 16,
    /** GUESS: room left round the words, as a share of the font size, across
     * and along. */
    padX: 0.25,
    padY: 0.1,
    /** Tuned by eye: line width as a share of the font size, and the
     * thinnest: about a fifth of a small letter's height, a fine felt pen
     * rather than a hairline (0.11 and 1.1 read spindly). */
    penWidthShare: 0.12,
    penWidthMin: 1.5,
    /** Tuned by eye: a writing pen's line keeps an even width and ends
     * round: how much pressure changes the width (the drawing pen's
     * `pen.thinning` is 0.35), and the taper at each end in line widths
     * (the drawing pen tapers over 2 and 4, which on a letter's short
     * strokes leaves hairline tips): none, so both ends are round. */
    thinning: 0.12,
    startTaperWidths: 0,
    endTaperWidths: 0,
    /** GUESS: time for one stroke of a letter as long as the font size; a
     * longer or shorter stroke takes more or less as length to the power of
     * `time.sizeExponent` (a hand of tempo 1). Tuned with the larger
     * letters so a short label is written at 3 to 4 letters a second. */
    strokeMs: 110,
    /** GUESS: pen-up between two strokes of one letter, between letters, and
     * across a space between words. */
    strokePenUpMs: [25, 45],
    /** Tuned by timing (2026-12-09): the least time one letter's strokes
     * take, pen-ups inside it included (a hand of tempo 1). Without it a
     * word of one-line letters ("call") came at over 5 letters a second. */
    letterMinMs: 200,
    letterPenUpMs: [40, 80],
    wordPenUpMs: [110, 180],
    /** GUESS: the longest one piece of writing takes for a hand of tempo 1;
     * longer writing is written faster to fit. */
    maxMs: 6000,
    /** Tuned by eye: how much one letter's size strays from the rest,
     * either way (0.05 made neighbouring letters visibly unequal). */
    sizeSpread: 0.03,
    /** Tuned by eye: how far the baseline drifts over a line, slowly, as a
     * share of the font size, and how far one letter sits off it on its own
     * (0.05 and 0.015 made short words bob). */
    baselineDrift: 0.03,
    baselineJitter: 0.008,
    /** Tuned by eye: how much the gap between two letters strays, as a
     * share of that gap (not of the letter: the font's 0.12 of a whole
     * advance moved letters by half a gap and made spacing uneven). */
    spacingSpread: 0.2,
    /** GUESS: the slant of a hand's letters, degrees (positive leans right).
     * Tuned by eye: a back slant beyond a degree or two reads as wobble. */
    slantDegrees: [-1.5, 8],
    /** Tuned by eye: how much one letter leans off the hand's slant, either
     * way, degrees (2 made neighbouring uprights visibly disagree). */
    letterLeanDegrees: 1.2,
    /** GUESS: a character with no letter in the alphabet is wiped in, left
     * to right, over this long. */
    wipeMs: 160,
    /** GUESS: its width, as a share of the font size. */
    wipeWidth: 0.62,
  },

  /** Pen ink (the outline handed to perfect-freehand). */
  pen: {
    /** GUESS: line width when the caller gives none, pixels. */
    width: 2.5,
    /** GUESS: how strongly pressure changes the width (perfect-freehand's
     * `thinning`), and its edge smoothing. */
    thinning: 0.35,
    smoothing: 0.5,
    /** GUESS: taper lengths at the start and the end, in stroke widths, and the
     * share of the stroke each may take at most (short strokes stay blunt, which
     * is RESEARCH as an observation: AlMeraj 2009). */
    startTaperWidths: 2,
    endTaperWidths: 4,
    startTaperShare: 0.15,
    endTaperShare: 0.25,
    /** GUESS: range the pressure is kept inside. */
    pressureRange: [0.2, 0.9],
  },

  /** Highlighter ink: a wide flat band. */
  marker: {
    /** GUESS: band width when the caller gives none, pixels. */
    width: 18,
    /** GUESS: how much pressure changes the band's width (far less than a pen). */
    widthSwing: 0.12,
    /** GUESS: lean of the chisel tip off square, degrees, which slants both ends. */
    nibSkewDegrees: 9,
    /** GUESS: opacity the caller should fill the band with so the text under it
     * keeps its contrast. */
    opacity: 0.35,
    /** GUESS: how much of a pen line's bow a highlighter swipe keeps. */
    bowGain: 0.5,
  },
} as const;

/** A source of numbers in [0, 1): the same seed always gives the same sequence. */
export type Rng = () => number;

/** mulberry32: a small, fast generator that is good enough for drawing and, unlike
 * `Math.random`, replays exactly. */
export function mulberry32(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A generator of its own for one named purpose under a seed. Each quantity draws
 * from its own stream, so adding a new one later never shifts the others and
 * marks already seen keep their shape. */
export function subRng(seed: number, purpose: string): Rng {
  return mulberry32(fnv1a(purpose, seed >>> 0));
}

/** A number between `low` and `high`. */
export function between(rng: Rng, low: number, high: number): number {
  return low + (high - low) * rng();
}

/** A bell-shaped number centred on 0 with spread 1, never beyond ±3 (the sum of
 * three draws), so one unlucky mark cannot fly off. */
export function bell(rng: Rng): number {
  return (rng() + rng() + rng() - 1.5) * 2;
}

/** The habits of one tutor's hand. Angles are radians. */
export interface Hand {
  /** The number every mark seed is mixed with. */
  readonly seed: number;
  /** Which way round closed shapes are drawn, as seen on screen. */
  readonly circleDirection: "counter-clockwise" | "clockwise";
  /** Where closed shapes usually start, as an hour on a clock face (12 is the top). */
  readonly circleStartClock: number;
  /** Whole-mark tilt; positive turns the mark counter-clockwise on screen. */
  readonly tilt: number;
  /** How much this hand stretches a circle along `axisAngle` (0.04 is 4%). */
  readonly axisScale: number;
  /** Direction of that stretch, measured counter-clockwise from the horizontal as
   * seen on screen. */
  readonly axisAngle: number;
  /** Duration multiplier: above 1 is a slower hand. */
  readonly tempo: number;
  /** The hand's pressure pattern: resting level, how much slow movement adds,
   * the lean toward the end (positive) or start (negative) of a stroke, and
   * the slow swings it makes along every stroke whatever the speed (`size` in
   * pressure, `cycles` over one stroke, `phase` in radians). */
  readonly pressure: {
    readonly base: number;
    readonly speedGain: number;
    readonly lean: number;
    readonly swings: ReadonlyArray<{
      readonly size: number;
      readonly cycles: number;
      readonly phase: number;
    }>;
  };
  /** Slope of underlines; positive rises to the right on screen. */
  readonly underlineSlant: number;
  /** From -1 (rounds corners and stops short) to 1 (runs past corners and ends). */
  readonly overshoot: number;
  /** How many strokes this hand draws a box in. */
  readonly boxStrokes: 1 | 4;
  /** Whether arrowhead strokes start at the tip (otherwise they end there). */
  readonly arrowHeadFromTip: boolean;
  /** Steadiness: multiplies every wander size. */
  readonly roughness: number;
  /** Slant of this hand's letters; positive leans them right. */
  readonly writeSlant: number;
}

const radians = (degrees: number) => (degrees * Math.PI) / 180;

/** The hand for a tutor, from any stable text (the class's voice id). The same
 * text always gives the same hand. */
export function createHand(seedText: string): Hand {
  const seed = fnv1a(`hand:${seedText}`);
  const h = HAND.habit;
  // One stream per trait, so a trait added later leaves existing hands alone.
  const draw = (trait: string) => subRng(seed, trait)();
  const range = (trait: string, [low, high]: readonly [number, number]) =>
    low + (high - low) * draw(trait);
  const sign = (trait: string, positiveShare = 0.5) =>
    draw(trait) < positiveShare ? 1 : -1;

  const counterClockwise = draw("direction") < h.counterClockwiseShare;
  const clockCentre = counterClockwise
    ? h.startClockCounterClockwise
    : h.startClockClockwise;
  return {
    seed,
    circleDirection: counterClockwise ? "counter-clockwise" : "clockwise",
    circleStartClock:
      clockCentre + (draw("start-clock") * 2 - 1) * h.startClockSpread,
    tilt: sign("tilt-sign") * radians(range("tilt", h.tiltDegrees)),
    axisScale: range("axis-scale", h.axisScale),
    axisAngle: radians(range("axis-angle", h.axisAngleDegrees)),
    tempo: range("tempo", h.tempo),
    pressure: {
      base: range("pressure-base", h.pressureBase),
      speedGain: range("pressure-speed", h.pressureSpeedGain),
      lean: range("pressure-lean", h.pressureLean),
      swings: [0, 1].map((k) => ({
        size:
          range(`pressure-swing-${k}`, h.pressureSwing) *
          (k === 0 ? 1 : h.pressureSecondShare),
        cycles: range(`pressure-cycles-${k}`, h.pressureSwingCycles),
        phase: draw(`pressure-phase-${k}`) * 2 * Math.PI,
      })),
    },
    underlineSlant:
      sign("slant-sign", h.risingShare) *
      radians(range("slant", h.underlineSlantDegrees)),
    overshoot: draw("overshoot") * 2 - 1,
    boxStrokes: draw("box-strokes") < h.continuousBoxShare ? 1 : 4,
    arrowHeadFromTip: draw("head-from-tip") < h.headFromTipShare,
    roughness: range("roughness", h.roughness),
    writeSlant: radians(range("write-slant", HAND.write.slantDegrees)),
  };
}

/** The seed for one mark drawn by one hand: stable for a mark id, different for
 * every other mark and for the same id under another hand. */
export function markSeed(hand: Hand, markId: string | number): number {
  return fnv1a(`mark:${markId}`, hand.seed);
}
