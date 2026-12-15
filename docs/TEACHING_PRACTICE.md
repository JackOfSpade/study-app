# Teaching practice for the live tutor

What the research says good teachers do when they walk a learner through code or a figure, what human teachers
get wrong, and how each point becomes a rule for the live tutor (`scripts/lib/live-tutor.mjs`, the HOW TO TEACH,
DRAWING and CHECKS sections). The goal is not realism. It is to keep the practices that raise learning per minute
and drop the habits that cost it. Written 2026-12-15 after a bug report: the tutor showed a code exhibit and in the
same breath asked a question about one line of it, with nothing pointed at.

## Practices worth copying

1. **Pointing guides attention, and novices need it most.** Instructors who point at what they are naming improve
   retention and transfer (meta-analysis of 83 articles, 662 effect sizes: g = 0.28 retention, g = 0.31 transfer;
   stronger for deictic gestures, i.e. pointing). Pointing makes learners look at the right content sooner and for
   longer, and the effect is largest for low prior knowledge (Educational Psychology Review 2024; Review of Education
   2026 eye-tracking review; Li, Wang & Mayer 2023). For novices, pointing together with the words beats pointing
   after them; for experts, pointing after the words is better (Chikha et al. 2024, an expertise-reversal effect).
   Rule: every time the tutor says "this line", "this loop", "that value", a mark goes on it, starting with the words.
2. **Walk the code, do not just display it.** A code block shown whole forces a novice to find where to look: students
   often do not know where to start tracing (Review of worked examples in programming, ACM TOCE 2022). Studying
   worked examples beats solving cold, and examples that show execution step by step, with a model of the machine
   (a picture of the variables changing), improve tracing for low prior knowledge learners (Bayman & Mayer; Mayer).
   The model has to be present while learning, not only at the test. Rule: after showing code, step through it in
   execution order, one mark per step, before any question about it.
3. **Segment, and pace by the learner.** Splitting an explanation into meaningful pieces gives small to medium gains
   in retention and transfer and lowers cognitive load (segmenting meta-analysis, 56 studies). Rule: one idea per
   stretch, a mark per idea, then a short pause or a small ask before the next piece.
4. **Make the learner do the thinking, in small steps.** Expert human tutors say little and ask a lot: they prompt,
   give hints that start general and get specific only as a last resort, and ask learners to explain their reasoning
   (Lepper and Woolverton's INSPIRE model; Chi's work showing prompting alone matches explaining). Self-explanation of
   worked examples helps most when guided, and unguided self-explanation hurts when prior knowledge is low. Rule: ask
   after a walkthrough, in the learner's own words, and make the first question small and concrete.
5. **Show the step, then ask for the step.** Effective tutoring dialogues are concrete and stepwise: they break a
   problem into executable moves, name the relevant fact and instantiate it with the current values (LAK 2026
   analysis of human tutoring). The weak patterns were praise with no follow-up and naming a concept with no
   scaffolding. Rule: no bare "Good", every reaction moves the learner to the next small thing.
6. **Predict, then check.** Predict-before-run (the PRIMM sequence: Predict, Run, Investigate, Modify, Make) and
   explicit line-by-line tracing with a sketch of memory raised novices' tracing scores by about 15% after five to
   ten minutes of teaching the strategy (SIGCSE 2018). Rule: before revealing what code does, ask what it will do for
   a specific input, then trace it on the board to compare.
7. **Fade the support as the learner shows skill.** Worked examples help novices; for learners who already know the
   material the same support is redundant or harmful (expertise reversal). Faded examples (steps removed one by one)
   beat full ones on algorithmic performance. Rule: the walkthrough length follows what the learner already showed:
   a refresher gets a quick marked pass; a new idea gets a full step-through.
8. **Wait long enough.** Classroom teachers wait about one second after a question; research recommends at least five
   seconds and not much beyond ten to twelve for a reproduction question. The app already waits as long as the learner
   needs; the rule is to keep that, and to avoid filling silence.

## Human habits to leave out

- Putting code up and asking about it before anyone has read it (the bug this file came from). A learner needs time
  to find the line, and the tutor's words and marks are what tell them where to look.
- Talking at the screen without pointing ("this line here"), which the learner cannot resolve.
- Asking "does that make sense?", which invites a yes and shows nothing.
- Lecturing for a long stretch with no turn for the learner.
- Praise or agreement with no next step.
- Showing the whole solution when a hint would do.
- Hurrying the pause after a question.

## How the rules reach the tutor

- Every code exhibit is walked: marks in the order of execution, at most one idea per stretch, with the pointing
  mark starting as the words begin.
- A question about code never comes in the same stretch that first shows it. The mark that locates the question's
  subject is placed, and left up, before the check opens, because marks are refused while a check is open (see the
  guard in `readMark`: an open check's own exhibits could hold the answer).
- Tracing questions use the scratch board for the changing values (a small table of the variables per pass).
- Drawing is the default way to say "here": whenever the words would be "this", "that", "here" or a position, a mark
  goes on it.

## Sources

- Gesturing onscreen instructors, three-level meta-analysis. Educational Psychology Review, 2024.
- Instructor presence in educational videos, eye-tracking review. Review of Education, 2026.
- Li, Wang & Mayer. Pedagogical agents' pointing gestures. Learning and Instruction 84, 2023.
- Ben Chikha et al. Eye-tracking analyses of a coach's pointing gestures timed with speech. Perceptual and Motor
  Skills, 2024.
- Meta-analysis of the segmenting effect. Educational Psychology Review, 2019.
- A review of worked examples in programming activities. ACM Transactions on Computing Education, 2022.
- Notional machine (memory model) code-tracing examples, as summarised in the worked-examples review above; An
  explicit strategy to scaffold novice program tracing. SIGCSE 2018.
- Lepper & Woolverton, INSPIRE model of expert tutoring; Chi et al., tutoring without explaining (summarised in
  CBE Life Sciences Education 2012).
- Wait time after teacher questions in case-based seminars. BMC Medical Education, 2024.
- Brief but impactful: how human tutoring interactions shape engagement. LAK 2026.
- Guided self-explanation with worked examples and cognitive load. ACM TOCE, 2025.

## Applied to the tutor prompt (2026-12-15)

Rules now in the tutor brief (`scripts/lib/live-tutor.mjs`): from B1, a WALKING THROUGH CODE AND FIGURES section for every class (never ask about an exhibit in the reply that first shows it, walk code in execution order by place and meaning, 12 to 25 spoken words per stretch, hand the turn back at least every three stretches); from B2, the mark meanings and rules in DRAWING, present only with drawing on (one meaning per kind, a mark on every deictic reference in the same sentence, one new mark per sentence, clear by id); from B3, the order of events in CHECKS, with the earlier secrecy rules kept.

Size and restored prose: the brief's size cap is now 36,000 bytes (it was 30,000), so the older teaching prose that an earlier pass had shortened is back word for word (the desk-side voice, never present a guess as settled, tracing in one or two sentences, never ask whether the learner is following, no greeting or recap after continue, give the learner a turn, show only what you are about to talk about, a label is seen not heard, and the rest of that list). One older rule was not restored whole: "say code in words ... n, or ten when n is null" contradicts B1 rule 2 (refer to code by place and meaning), so only its ban on backticks and code operators stays. Also added from B2/B3, with drawing on only: bracket a block with a label of three words or fewer, trace tables one row per pass with the learner filling the next cell, two names sharing one list drawn as labels with arrows to one box, at most three marks emphasised, the stroke starts before the word, and no label, arrow, strike, good or bad mark or later trace row left up before a question. A one-off lesson's brief has no interview, curriculum, roadmap or track wording.

Still enforced in code only, not in the prompt: the freeze exceptions during an open check (re-pulse of a locator, scribing the learner's words, a point-rung hint mark), the answer-token speech filter, and the mark governor.

Enforced in code by the gates job, not by the prompt: E1 (hold a check in the reply that first shows its exhibit), E2 (the target must have been marked earlier), E3 (stale marks cleared at check open) and E4 (a read pause before the question). The relay's refusal of marks and boards while a check is open is unchanged.
