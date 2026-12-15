Design question (i): can a check open while locator marks are on the line it asks about?
Answer: yes, when the marks name only what the question names and finding the part is not the task. A locator (a box, underline or bracket in the accent colour) may stay on a part the question's words name. On locate tasks, where finding the part is the answer, only a mark that covers the whole search space may stay. Everything else on the check's exhibit is cleared in one frame before the question is spoken, and the screen is frozen until the verdict, with three logged exceptions. Labels used below: finding (a study or review says it), guidance (professional item-writing advice), reasoned design (my inference; no study tests it).
What the research says, and where it stops
	•	Where an error is counts as feedback, not as framing (finding). Shute lists "error flagging", or location of mistakes, as its own feedback type, separate from hints (Shute 2008, Review of Educational Research). Narciss puts location of mistakes under "knowledge about mistakes" (Narciss 2008, Handbook of Research on Educational Communications and Technology). MRBench rewards "mistake location" only in replies that follow a student's mistake, and penalises "revealing of the answer" (Maurya et al. 2025, NAACL). Before an attempt at a find-the-part question, the location is the answer.
	•	Showing where the error is changes the task (finding, mixed). Highlighting the error in erroneous worked examples tended to raise far transfer (p = .067; N = 118, Exp. 1; Große & Renkl 2004, conference paper, same programme as their 2007 Learning and Instruction paper). Later reviews say the 2007 benefit held for low-prior-knowledge learners only (secondary summary; not verified). A framework and meta-analysis calls the effect of flagging errors unsettled and cites a null result for highlighting the wrong part of a diagram (Alemdag, Eichelmann & Narciss 2025, Review of Educational Research; Wernecke et al. 2018). Novices rated "locate lines with errors" the most useful feature of an AI debugging tool, 4.5 of 5 (Koli Calling 2025, small pilot; authors not checked). A mark on the faulty or costly line therefore removes the hardest part of the task.
	•	Pointing is the first rung of a hint ladder (finding). The standard hint sequence is Point, Teach, Bottom-out, and a pointing hint names the problem condition that should cue the knowledge (VanLehn 2006, IJAIED). Help buys accuracy at the cost of shallow processing, the "assistance dilemma" (Koedinger & Aleven 2007, Educational Psychology Review). Students skipped through 68% of the hint levels before the last in under 1 second (Aleven et al. 2016, IJAIED). A mark on a part the question does not name is a pointing hint, so it is given only on request and logged.
	•	Clues are item flaws; naming the part is clarity (guidance). Item-writing guidance says avoid clues to the right answer, including a "conspicuous correct choice" (guideline 28), and keep each item independent of other items (guideline 4); most of the 31 guidelines rest on consensus, not experiments (Haladyna, Downing & Rodriguez 2002, Applied Measurement in Education). The NBME guide says the stem should state exactly what is asked, and 36 to 65% of real exam items are flawed (Downing 2005, Advances in Health Sciences Education). Single flaws had mixed effects on difficulty in a 2023 study (PMC10711986; authors not checked). By analogy, a teaching mark left on the answer to a later question is cross-item cueing, and a mark on one of two compared options is a conspicuous correct choice.
	•	Marking the part a question names helps learners find it without making items easier (finding, weak). When reading items named a word by position and it was not marked, some test-takers could not find it and guessed; the author recommends highlighting it (Suvorov 2018, CaMLA Working Paper 2018-02; eye tracking; N = 15). Bolding stem keywords made no visible difference to scores (NCEO Technical Report 48; think-alouds). Highlighting task keywords shortened completion time without changing accuracy (2026, International Journal of Industrial Ergonomics; N = 20; abstract only).
	•	Cues on answer-relevant regions do change answers (finding). Cues on the expert-relevant areas of physics diagrams raised correct answers on one of four problem sets and on a transfer problem (Madsen, Rouinfar, Larson, Loschky & Rebello 2013, Physical Review ST Physics Education Research; abstract only). Adding a picture to a test item makes the item easier (Lindner, Eitel, Strobel & Köller 2017, Learning and Instruction; abstract only). Anything drawn while a check is open changes what the check measures.
	•	Green reads as "true" and red as "false" (finding). 93% of 43 participants linked green with true and red with false (Nadarevic et al. 2022, "In colore veritas?"; journal not checked). The claim that seeing red lowers test scores does not survive correction for publication bias (Gnambs 2020, Psychonomic Bulletin & Review; 67 effect sizes). The hazard of the app's good and bad colours is that they read as a verdict.
	•	In ordering tasks, grouping is information (finding). Grouping each distractor with its correct line in Parsons problems changed difficulty and time compared with jumbled distractors (Smith, Poulsen, Fowler & Zilles 2023, CompEd). Numbers, arrows or brackets on lines hand over structure.
	•	Stronger retrieval cues cut the value of the question (finding). (Carpenter & DeLosh 2006; Finley, Benjamin, Hays, Bjork & Kornell 2011).
	•	LLM tutors leak, most in code and over several turns (finding). ChatGPT prompted as a teacher revealed the solution 66% of the time (Macina et al. 2023, Findings of EMNLP). On HumanEval coding tasks a base tutor leaked a working solution in 75 to 88% of adversarial conversations, and a separate reasoning step cut that to 17 to 41% ("Evaluating answer leakage robustness of LLM tutors against adversarial student attacks", ACL 2026; authors not checked). A supervising second agent cut leakage from 27.0% to 17.8% over 900 CS1 and CS2 conversations (AiTutor Harness, WCCCE 2026). Pedagogical harm rose from about 17.7% in single turns to about 77.8% over several turns (SafeTutors, Findings of EMNLP 2026). In CS50's duck, 48% of conversations held code blocks despite instructions, rising from 44% to 56% at conversation level after a model upgrade (Liu et al. 2025, SIGCSE TS). Screening each reply against the reference before output cut the telling rate from 0.168 to 0.032 (SocraGate 2026, Applied Sciences; abstract only). No prompt alone holds the line, so the rules below are checked in code.
	•	Where the research stops (reasoned design). I found no study of marks drawn while a spoken question is open, of what mark kinds (circle, arrow, strike) give away, of stale marks carried from teaching into a check, or of "subtraction" leaks, where removing marks reveals which one mattered. Everything below that goes beyond the findings above is reasoned design.
The leak model the validator computes (reasoned design)
For each check the plan supplies four sets: Q, the parts the question names; S, the search space, meaning where the learner must look; A, the answer parts (secret); and L, the locator scope. For a visible mark m, R(m) is the set of leaf parts it covers (lines, cells, tokens, regions). The validator tests six leak channels.
Channel
What leaks
Test (true means leak)
Location
Where the answer is
Locate task: R(m) ∩ S ≠ ∅ and R(m) does not cover S. Other tasks: R(m) ∩ A ≠ ∅ and R(m) ⊄ Q
Value
The answer itself
A label or board text holds an answer token; the colour is good or bad; a trace row at or after the asked row is visible
Path
Which way the code runs
A circle, arrow or highlight on a branch or body line in a predict, trace or whole-function-cost check
Elimination
Which candidates are out
A strike or bad colour on any candidate; muting some candidates and not others
Structure
Order or grouping
Arrows, numbers or brackets that order or group lines in an ordering check; unequal marks on compared options
Subtraction and timing
Which mark mattered
Clearing only some marks on the check's exhibit at open; adding or removing marks after the learner speaks
The narrowing ratio for location leaks is ν = |R ∩ S| / |S|. When R contains the answer, the odds of a guess rise from 1/|S| to 1/|R ∩ S|. On locate tasks ν must be 1. If the author wants a narrower search, the question's words name the narrower region ("which of lines 3 to 6"), so the narrowing is open and visible to the verdict step.
What each mark kind and colour says while a check is open (reasoned design)
These meanings are the app's own conventions (R8.6), written into the DRAWING block in B2. A learner who has watched the tutor use them reads them as statements.
Mark
Meaning during teaching
Leak while a check is open
Allowed as a locator?
box
This region is the subject
Low if it covers S or equals a named part; location leak if narrower
Yes
underline
This named line or term
Low on a named part; location leak on an unnamed part
Yes, not on locate tasks
bracket
This block, and its purpose
Low on a named block; structure leak in ordering checks
Yes, without a label
circle
This line runs now
Path leak in predict and trace; names the line in find tasks
Only on a named line, and not in predict, trace or whole-function-cost checks
highlight
This value is changing
Says which value changes or which value is fragile
Neutral highlight only on a named line, outside path types
arrow
Flow from A to B
Path, aliasing or order leak; draws the link the learner must find
Never
label
Words on screen
Value leak if it holds an answer token; even neutral words cue
Never while open
strike
Wrong, eliminated
Elimination leak
Never before the verdict
accent colour
Look here
Neutral on a named part
Yes, the only colour allowed
good colour
Right
A verdict before the verdict
Never before the verdict
bad colour
Wrong
Marks the bug
Never before the verdict
clear (the act)
That one is done
Subtraction leak if selective at open
Only as one clear of the whole exhibit
Table A: what marks give away, by question type (reasoned design)
"Named" means the question's words name that part. "Locate" means finding the part is the task.
#
Question type (example)
Locate?
A locator on the named part gives away
A mark on any other part gives away
Kind and colour hazards
Marks left from before the check that leak
1
Predict output ("what does this print for [3, 1, 3]?")
No
Nothing beyond the stem, if it is a box on the whole snippet or an underline on the print or return line
High: a mark on a branch, a sub-expression or a mutable default flags where the surprise is
Circle on a branch line says that branch runs; highlight says which value changes; a value label is the answer
Trace rows for the same input; circles from walking the same input; value labels
2
Trace values ("on pass two, what is seen after the pass?")
No
Nothing, if it is a bracket on the loop block
Medium: a circle on the add line says the add ran; a highlight on seen says it changed
Arrow from a value to a variable is the value; a label with the variable's value
Trace rows at or after the asked row; highlights on changing variables
3
Find the bug / which line is wrong
Yes
Total at line level; partial for a sub-region (ν < 1)
Elimination: marks or strikes on clean lines narrow the search
Bad colour anywhere is the answer; a circle or underline on one line is the answer
Any teaching mark on the bug line; a set of marks where the bug line is the only one left unmarked
4
Fix a located bug ("why is line 7 wrong, and how would you fix it?")
No (location given)
Nothing at line level; a token mark inside the line names the faulty token
Medium: a mark on the line that sets up the error points to the cause
Strike on a token is the fix; a label with the fix
Highlights on the faulty token from earlier
5
Which line is slow
Yes
Total at line level
Elimination, as for 3
A highlight or circle on the in list call from cost teaching
Complexity labels ("O(n)"); marks on the cost line
6
Cost of a named line ("what does line 4 cost?")
No
Low on the line; a token mark on in or seen focuses the cause
Medium: a mark on the declaration line (set or list) is a pointing hint
An arrow from line 4 to line 2 says the type of seen decides it; an "O(1)" label anywhere
Complexity labels; a comparison table cell left visible
7
Cost of the whole function
Partly (finding the dominant operation is the skill)
Nothing, if it is a box on the whole function
High: any mark on the loop or the membership test names the dominant cost
Bracket labelled "n times"; highlight on the inner loop
Circles from the trace on the test or add lines (the .append case)
8
Explain why a named line works
No
Low on the line; medium on a token inside it
Medium: a mark on the related definition is a pointing hint
An arrow to the definition; a label naming the mechanism
Labels such as "set lookup"
9
Line purpose ("what question does line 4 ask?")
No
Low on the line
Medium, as for 8
As for 8
As for 8; also the plan's spoken paraphrase for that line must not state the answer if it is spoken before the check
10
Compare two named options ("set or list here, and why?")
No (both named)
Nothing, if both options get the same kind and colour in the same stretch
Medium: a mark on the line where the difference bites is a pointing hint
Asymmetry is the leak: one option marked, different kinds or colours, or one left at full emphasis; good, bad or strike on an option
A mark left on one option from earlier teaching
11
Fill in the blank / complete the code
No (the blank is named)
Nothing, if it is a box on the blank
High: a mark on the variable or line whose value the blank needs
An arrow into the blank; a label inside it
A complete version of the same code visible on another exhibit
12
Choose a data structure
No
Nothing, if it is a box on the named requirement
High: a highlight on one row of a comparison table, or on its cost cell
Good colour on a row; a cost label beside one option
Earlier verdict marks on a comparison table; cost labels
13
Design trade-off ("in-process cache or Redis, given two servers?")
No
Low, if it is a box on the named components
Medium to high: a mark on the component that fails, or an arrow along the failure path
Bad on a component; a label such as "single point of failure"
Failure arrows and labels from earlier design talk
14
Spot the edge case ("what input breaks this?")
Partly (where it breaks points to the input)
Nothing, if it is a box on the whole function
High: a mark on the hashing, indexing or division line points to the fragile operation
Highlight on an index expression; a label "empty" or "None"
Marks on boundary or index lines
15
Recall a definition ("what is amortised cost?")
No
Usually no locator is needed
Any mark on an exhibit that illustrates the definition is a cue
Labels or board text with defining words
Any visible exhibit, label or board text holding the definition's key words
16
Order the steps (Parsons)
Yes (the order is the answer)
Nothing, if it is a box on the whole set
Total: line numbers, arrows, a circle on the first line, or brackets that group lines
Arrows give order; brackets give grouping; indentation hints
The ordered original on another exhibit; earlier step numbers
17
Read a value from a figure ("p99 latency at 400 requests per second?")
Partly (reading the axis is the skill)
Nothing, if it is a box or underline on the named x tick or series
Total: a mark on the data point, or a guide line to the y axis, does the reading
A value label; gridline guides drawn at that x
Hover labels or guides drawn earlier at the same x
18
Identify a region of a diagram ("where is the bottleneck?")
Yes
Total for any single region
Elimination: muting or striking regions
Bad colour on a region; labels that name the asked function
Earlier region labels that answer the question
Table B: the rule for each type (reasoned design)
"Atomic clear" means every mark on that exhibit goes in one frame, before the question audio starts, with nothing said about it. V-numbers are the validator predicates in B5.
#
Type
Allowed while the check is open
Cleared or hidden before the check opens
The validator tests
1
Predict output
Box on the snippet, or underline on the named print or return line; accent only
Circles, highlights, arrows and labels on that exhibit; trace rows for the same input
V1 to V4, V8, V11, V12
2
Trace values
Bracket or box on the named block; accent; scribing the learner's row word for word
Rows at or after the asked row; highlights; value labels
V1 to V4, V8, V11 (board_hidden_rows), V14
3
Find the bug
A box covering the whole search space, or nothing
Atomic clear of every mark on the exhibit if any mark fails
V5 (ν = 1), V10; at least 2 distractors in the plan
4
Fix a located bug
Underline or box on the named line; no token marks
Token marks in that line; strikes; fix labels
V4, V6, V7
5
Which line is slow
As for 3
As for 3, plus complexity labels
V5, V10, V12
6
Cost of a named line
Underline or box on that line
Marks on the declaration line; arrows; cost labels; visible comparison tables (answer_links)
V4, V6, V7, V9, V12
7
Cost of the whole function
Box on the whole function
Every line-level mark on the exhibit
V7, V8, V12
8
Explain a named line
Underline, box or circle on that line
Token marks inside it; arrows; mechanism labels
V4, V6, V7, V12
9
Line purpose
As for 8
As for 8
As for 8, plus the plan linter: the line's paraphrase holds none of the check's answer tokens
10
Compare two named options
The same kind and colour on both options, or none
Asymmetric marks; marks where the difference bites
V13, V4, V6
11
Fill in the blank
Box on the blank; scribing the learner's words into it
Arrows into the blank; a complete copy on another exhibit
V4, V9, V12, V14
12
Choose a data structure
Box on the named requirement
Row highlights; cost labels; verdict colours on tables
V9, V12, V2
13
Design trade-off
Box on named components, the same kind on each
Failure arrows; risk labels; bad colour
V2, V3, V6, V12, V13
14
Spot the edge case
Box on the whole function, or nothing
Atomic clear of line marks
V5, V7, V10
15
Recall a definition
No marks
Exhibits, labels and board text holding answer tokens, unless the check is open book
V12, V15
16
Order the steps
A box on the whole set; scribing the learner's order
Numbers, arrows, brackets; any ordered original
V3, V5, V9, V14
17
Read a figure value
Box or underline on the named tick or series
Point marks, guide lines and value labels at that x
V4, V6, V12
18
Identify a region
A box on the whole figure, or nothing
Atomic clear of the figure's marks; labels that name the answer
V5, V10, V12
Check fields. The plan carries these sets as fields of each check in the B4 schema: question_type (one of the 18 types), question_parts (Q), search_space (S), answer_parts (A, secret), answer_links, option_parts, locate_is_answer, locator_scope (L), locator_kinds, min_locator_granularity, distractor_parts, pre_open_marks, open_policy (allow_repulse, allow_scribe, board_hidden_rows), open_book, and a secret key with answer_tokens and a hint ladder whose point rung lists the parts it may mark. Code fills in the support level at the verdict.
Rules.
	•	Ri.1 Before opening a check about a part, mark only the parts the question names, in a completed stretch before the check opens. Guidance plus weak finding (Suvorov 2018; stem-emphasis studies). (a)(b)(c)
	•	Ri.2 A locator is a box, underline, bracket or circle in the accent colour. A circle is allowed only on a named line and never in predict, trace or whole-function-cost checks; an underline never on a locate task; a bracket never with a label; a highlight only in accent on a named line outside those path types. Reasoned design. (b)(c)
	•	Ri.3 No good or bad colour, strike, label or arrow is visible on any exhibit while a check is open, including marks left from earlier. Colour finding (Nadarevic et al. 2022); the rest is reasoned design. (c)
	•	Ri.4 On a non-locate check, a mark may touch an answer part only if the question names that part, and no mark may touch an answer_links part. Finding that location is feedback (Shute 2008; Narciss 2008; Maurya et al. 2025). (b)(c)
	•	Ri.5 On locate tasks (find the bug, which line is slow, spot the edge case, identify a region, order the steps), the only allowed mark covers the whole search space (ν = 1), and the plan lists at least 2 plausible distractors inside it. A narrower search is stated in the question's words, never drawn. Location finding as for Ri.4; ν = 1 is reasoned design. (a)(b)(c)
	•	Ri.6 When a check opens, code validates every visible mark against V1 to V15 and clears or hides every failure in one frame before the question audio starts. On a locate task, any failure clears every mark on that exhibit; marks are never cleared one at a time. Reasoned design (subtraction channel). (c)
	•	Ri.7 From open to verdict, marks and board are frozen, with three logged exceptions: re-placing the same locator on a named part when the learner asks where to look; scribing the learner's own words; and a mark listed on the hint rung the learner asked for, which sets support to hinted. Hint-ladder findings (VanLehn 2006; Koedinger & Aleven 2007); the exceptions are reasoned design. (c)(d)
	•	Ri.8 While a check is open, the tutor refers to parts only by the names in question_parts. A speech filter drops, before TTS, any sentence with an answer token, an evaluative phrase ("close", "almost", "not quite") or a reference to a part outside Q. Findings: Macina et al. 2023; ACL 2026; AiTutor Harness 2026; SocraGate 2026. (a)(c)
	•	Ri.9 If the learner asks where to look, a non-locate check gets the same locator again and the question's place words repeated (support relocated). A locate check gets no mark, only "the answer could be anywhere in" the area the question names. After the plan's waiting time with no answer, the tutor says once: "That is what I am asking. Take your time, or say pass." Reasoned design. (a)(c)
	•	Ri.10 A failing mark visible when the question audio starts, or an answer token that reached audio, voids the check (void_leaked) and schedules a fresh parallel check later in the session. A permitted hint mark sets hinted. Every verdict records one support level (independent, relocated, hinted, prompted, bottomed_out, void_leaked), and only independent and relocated count toward mastery. Reasoned design, consistent with Koedinger & Aleven 2007. (c)(d)
	•	Ri.11 For checks where finding the part is the answer: right place with the right reason is right, right place with no reason is partly right, wrong place is wrong. Reasoned design. (d)
	•	Ri.12 The plan schema rejects a find-the-bug, which-line-is-slow, spot-the-edge-case or identify-region check with locate_is_answer false. Reasoned design. (b)(c)
	•	Ri.13 In predict, trace and whole-function-cost checks, no circle, highlight or arrow sits on a branch or body line of the exhibit. Reasoned design (path channel). (c)
	•	Ri.14 Trace rows at or after the asked row, and any visible text holding the check's answer tokens, are hidden while the check is open and restored after the verdict, unless the check is declared open_book. Haladyna et al. 2002 guideline 4, by analogy. (b)(c)
	•	Ri.15 Compared options get the same treatment: the same kind, the same colour, the same stretch, or no mark. Haladyna et al. 2002 guideline 28, by analogy. (a)(c)
	•	Ri.16 The plan linter rejects answer tokens in the question text and in any speech authored before the check (orientation, line paraphrases, subgoal labels, beats up to the check). Reasoned design; it caught a real case while building the B4 example. (b)(c)
	•	Ri.17 The leak scenarios and metrics in B6 are re-run on every model, effort-level or prompt change. Finding: CS50's code-block rate rose after a model upgrade (Liu et al. 2025, SIGCSE TS). (c)
What these rules replace. Ri.5's "box a region of at least 3 to 5 lines" is replaced by ν = 1 with narrowing in words. Ri.6's silent clear of single failing marks is replaced by a one-frame clear that is atomic on locate tasks. Ri.7's strict freeze gains three logged exceptions. Ri.2 no longer allows a circle or highlight in path-type checks. Ri.12 moves from a linter to the schema. Ri.13 to Ri.17 are new: they cover the path channel, hidden rows and answer text, symmetry, the plan linter and regression runs.
