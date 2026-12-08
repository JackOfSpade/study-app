/** What the learner is asked before each topic, in plain words. The dialog
 * (src/main.ts openIntakeDialog) and the in-class intake step show `ask` as
 * the heading and `detail` under it; the learner answers in their own words. */
export interface TopicQuestion {
  /** A short, direct question in plain words; the dialog heading. Ends with "?". */
  ask: string;
  /** 1-3 plain sentences: what the topic covers in everyday words, then one or two follow-up questions (what they've done with it, what feels new or shaky). */
  detail: string;
}

const PY: Record<string, TopicQuestion> = {
  "PY:T01": {
    ask: "How comfortable are you writing Python and checking that it really works?",
    detail:
      "This covers picking the right data structure for a job, working out how fast your code runs and how much memory it needs, explaining why it gives the right answer, and writing tests for tricky cases like empty input or duplicates. Which of these have you done before, and which feel new or shaky?",
  },
  "PY:T02": {
    ask: "How do you handle lists, text and grids of data in Python?",
    detail:
      "This is about walking through a list or a string once while keeping track of what you need, working from both ends, changing data in place, and moving around a grid without stepping off the edge. What have you written like this, and where do you get stuck?",
  },
  "PY:T03": {
    ask: "How often do you reach for dictionaries and sets to count or look things up?",
    detail:
      "This covers using a dictionary, a set or a counter to remember what you have already seen, counting how often things appear, and keeping running totals so you can skip a slow search. Have you solved problems this way, and which parts feel new or unclear?",
  },
  "PY:T04": {
    ask: "Have you solved problems by moving two markers through the data?",
    detail:
      "This is the trick of keeping one position at each end of a sorted list, or two positions moving together, to find pairs or tidy up data without extra space. Have you used it, and do you know when it works and when it doesn't?",
  },
  "PY:T05": {
    ask: "Do you know how to slide a window across a list or a string?",
    detail:
      "This covers looking at a stretch of items that grows and shrinks as you move along, such as the longest piece that meets a rule, while updating your answer cheaply at each step. What have you tried with this, and which parts feel shaky?",
  },
  "PY:T06": {
    ask: "How do you use stacks and queues when solving problems?",
    detail:
      "This covers last-in-first-out and first-in-first-out structures, using them for things like matching brackets or going level by level, and the trick of keeping a stack or queue sorted to find the next bigger value. What have you done with these, and what is unfamiliar?",
  },
  "PY:T07": {
    ask: "How do you feel about working with linked lists?",
    detail:
      "This covers walking a chain of nodes safely, reversing or splicing it without losing the rest, using a placeholder node to simplify edge cases, and spotting loops with a fast and a slow pointer. Have you written this kind of code, and which parts feel new or shaky?",
  },
  "PY:T08": {
    ask: "How comfortable are you with sorting, binary search and overlapping ranges?",
    detail:
      "This covers knowing when sorting makes a problem easier, writing a binary search that never gets the edges wrong, merging or scheduling ranges like meeting times, and sweeping through events in order. What have you done with these, and where do you slip up?",
  },
  "PY:T09": {
    ask: "Have you written recursive code or tried every option with backtracking?",
    detail:
      "This covers a function that calls itself with a smaller problem, and exploring choices such as permutations or subsets by trying one, going deeper, then undoing it. Which of these have you done, and what feels confusing?",
  },
  "PY:T10": {
    ask: "How well do you know trees, and how do you walk through them?",
    detail:
      "This covers going down a tree depth-first or level by level, collecting information from the branches below a node, and using the ordering rule of a binary search tree. Which of these have you written yourself, and which feel new or unclear?",
  },
  "PY:T11": {
    ask: "Have you used a heap to keep track of the biggest or smallest items?",
    detail:
      "This covers Python's heapq module, always getting the next most urgent item, keeping only the top few from a long stream of data, and merging sorted lists. Have you used it before, and which parts feel new or shaky?",
  },
  "PY:T12": {
    ask: "How do you turn a problem into a graph and search through it?",
    detail:
      "This covers describing connections between things, walking through them depth-first or breadth-first without going in circles, finding shortest routes, and working out an order when some things depend on others. What have you tried, and what is new to you?",
  },
  "PY:T13": {
    ask: "Have you solved problems by saving and reusing answers to smaller versions of them?",
    detail:
      "This is solving a big problem by solving smaller overlapping ones once and reusing the answers, which means deciding what each saved value means and how it builds on earlier ones. What have you done with it, and which parts feel hard to get started on?",
  },
  "PY:T14": {
    ask: "Do you know when a greedy approach is safe to use?",
    detail:
      "This covers making the best-looking choice at each step, working out why that choice can never hurt, and spotting cases where it gives the wrong answer so you need something else. Have you tried this, and how do you decide when it's safe?",
  },
  "PY:T15": {
    ask: "How comfortable are you with bit tricks, number puzzles and range queries?",
    detail:
      "This covers working with the individual bits of a number, remainders and wrap-around positions, running totals for quick range sums, and how Python's whole numbers behave. Which of these have you used, and which feel unfamiliar?",
  },
  "PY:T16": {
    ask: "How do you approach a coding interview from the first question to the last test?",
    detail:
      "This covers asking the right questions before you start, comparing a few approaches and explaining your pick, writing the code in clear steps, checking it by hand, and adapting when the interviewer changes the problem. What parts have you practised, and which feel shaky?",
  },
};

const PE: Record<string, TopicQuestion> = {
  "PE:T01": {
    ask: "How do you turn a vague product request into something you can build?",
    detail:
      "This covers working out what the user really needs, separating the problem from the first solution someone suggests, choosing a small first version and what you leave out, and writing down how you will know it's done. Have you done this before, and which parts feel new?",
  },
  "PE:T02": {
    ask: "How do you tell whether a new feature is working for users?",
    detail:
      "This covers choosing the number that shows success and the ones that warn you of harm, deciding which events to record, spotting gaps in tracking, and reading the results of an A/B test without over-trusting them. What have you worked with, and which parts feel shaky?",
  },
  "PE:T03": {
    ask: "How do you break a feature into pieces and explain your plan to others?",
    detail:
      "This covers splitting work into small slices that each deliver something, spotting unknowns that could throw off an estimate, giving a rough time with your assumptions, writing a short proposal, and explaining when a decision changes. What have you done here, and what feels new?",
  },
  "PE:T04": {
    ask: "What happens in the browser between typing a web address and using the page?",
    detail:
      "This covers how a page loads and gets built, how clicks and key presses reach your code, how network requests succeed or fail, and why slow JavaScript makes a page feel stuck. Which of these could you explain today, and which feel unclear?",
  },
  "PE:T05": {
    ask: "How do you split a screen into components and decide where state lives?",
    detail:
      "This covers choosing what each component owns, telling real state apart from values you can calculate, passing data and events between components, and knowing when a component keeps or loses its state. What have you built, and where does it get confusing?",
  },
  "PE:T06": {
    ask: "How do you build forms and handle things that load or save in the background?",
    detail:
      "This covers checking input, showing waiting, success and error states, stopping double submits, keeping the page address in step with what's on screen, and making sure an old response never overwrites a newer one. What have you done, and which parts feel new?",
  },
  "PE:T07": {
    ask: "How do you manage data that comes from a server in a web app?",
    detail:
      "This covers keeping fetched data separate from what's only on screen, caching it, refreshing it when it goes stale, and updating the screen right away before the server confirms. Have you worked with this, and which parts feel unfamiliar?",
  },
  "PE:T08": {
    ask: "How do you make a page work for everyone, on any screen and in any language?",
    detail:
      "This covers using the keyboard and screen readers, sensible labels and focus, layouts that adapt to small screens, and getting a page ready for translation and different date or number formats. What have you done, and which parts feel new or shaky?",
  },
  "PE:T09": {
    ask: "What do you do when a web page feels slow?",
    detail:
      "This covers finding what makes a page load or respond slowly, loading less up front, avoiding needless redraws, and making waiting feel shorter for the user. Have you measured and fixed this kind of problem, and which parts feel new?",
  },
  "PE:T10": {
    ask: "How do you design the data and API calls behind a feature?",
    detail:
      "This covers deciding what the front end and back end promise each other, shaping the data for a product feature, handling errors, paging and changes over time, and keeping old versions working. What have you designed, and which parts feel unclear?",
  },
  "PE:T11": {
    ask: "How do you handle logging in, permissions and different customers in a feature?",
    detail:
      "This covers how sessions and logins work, deciding who may see or change what, keeping one customer's data apart from another's, and what the screen should do when access is missing. Which of these have you worked on, and which feel new?",
  },
  "PE:T12": {
    ask: "How do you deal with subscriptions, billing and other services your product relies on?",
    detail:
      "This covers the lifecycle of a customer account, payments, emails and other outside services that can be late, repeat themselves or fail. Have you built features that depend on these, and what felt new or hard?",
  },
  "PE:T13": {
    ask: "How do you decide what to test in a feature and how?",
    detail:
      "This covers choosing which tests give the most confidence, testing behaviour a user would notice instead of internal details, handling slow or flaky tests, and testing against a fake server. What kinds of tests have you written, and where do you feel unsure?",
  },
  "PE:T14": {
    ask: "How do you find your way around code you've never seen and fix a bug safely?",
    detail:
      "This covers tracing how a feature works from the screen down, reproducing a bug, narrowing down the cause, and making a small change you can trust. Have you done this on someone else's code, and which parts feel shaky?",
  },
  "PE:T15": {
    ask: "How do you review someone else's code, or get your own reviewed?",
    detail:
      "This covers spotting real problems over style quibbles, explaining why something matters, judging whether a rename or refactor is worth it, and looking beyond the changed lines. Have you given or received reviews, and what feels new?",
  },
  "PE:T16": {
    ask: "How do you release a feature gradually and undo it if it goes wrong?",
    detail:
      "This covers turning features on with flags, rolling out to a few users first, changing data without breaking older versions, and deciding in advance when to roll back. What have you done here, and which parts feel unfamiliar?",
  },
  "PE:T17": {
    ask: "What do you do when a feature breaks in production?",
    detail:
      "This covers recording what users actually experience, reading logs and graphs to find who is affected, deciding how urgent it is, choosing between rolling back and a quick fix, and checking the fix worked. Have you handled this, and which parts feel new?",
  },
  "PE:T18": {
    ask: "How do you design what users see when things are loading, empty or broken?",
    detail:
      "This covers planning every state of a screen, giving feedback that fits the action, offering undo or retry, writing clear messages, and recovering without losing the user's work. What have you done, and which parts feel shaky?",
  },
  "PE:T19": {
    ask: "How would you own a feature from the first idea all the way to launch?",
    detail:
      "This covers connecting a requirement to the screen, the API, the data, permissions, tests and tracking, finding where pieces could fail together, and building a thin first slice. Have you done this end to end, and which parts feel new?",
  },
  "PE:T20": {
    ask: "How do you use AI tools when you write software?",
    detail:
      "This covers treating AI suggestions as ideas to check, reviewing generated code for mistakes and security, sharing only the context a task needs, confirming claims with tests, and being able to explain the final result. What have you done, and which parts feel unfamiliar?",
  },
  "PE:X01": {
    ask: "Have you built or thought about apps for phones and several platforms?",
    detail:
      "This covers how mobile apps differ from web pages, sharing code across platforms, working offline or on a poor connection, and getting apps into users' hands. What experience do you have, and which parts feel new?",
  },
  "PE:X02": {
    ask: "Have you worked on growth features or run experiments on real users?",
    detail:
      "This covers sign-up and onboarding flows, tracking what users do, running tests that compare two versions, and judging whether a change really helped. What have you done with this, and which parts feel unclear?",
  },
  "PE:X03": {
    ask: "Have you built features that use a large language model?",
    detail:
      "This covers designing around slow, costly or wrong answers, giving the model the right context, checking quality with a set of test examples, and finding out why a workflow failed. What have you tried, and what feels new or shaky?",
  },
  "PE:X04": {
    ask: "Have you worked on shared components, design systems or front-end tooling?",
    detail:
      "This covers building reusable components other teams depend on, styling tokens and themes, documentation, versioning, and the build tools behind a front end. What have you worked on, and which parts feel unfamiliar?",
  },
  "PE:X05": {
    ask: "Have you built features that connect to other companies' systems?",
    detail:
      "This covers single sign-on, importing and syncing data, webhooks, admin controls and audit trails for business customers. What have you worked on here, and which parts feel new or unclear?",
  },
  "PE:X06": {
    ask: "Have you built tools that other developers use?",
    detail:
      "This covers command-line tools, APIs, SDKs and plugins, writing docs and examples, error messages that help, and keeping changes from breaking users. What have you built or used, and which parts feel unfamiliar?",
  },
  "PE:X07": {
    ask: "How would you design a big front-end feature like a live editor or a chat?",
    detail:
      "This covers laying out the pieces of a screen, choosing between polling and live connections, showing huge or fast-changing lists smoothly, and handling several people editing at once. Have you designed anything like this, and where do you feel unsure?",
  },
  "PE:X08": {
    ask: "How do you cope with writing JavaScript for a user interface against the clock?",
    detail:
      "This covers how closures, this and promises behave, writing small helpers such as debounce or an event emitter, and building a working component in plain JavaScript or React within a time limit. Have you practised this, and which parts feel shaky?",
  },
  "PE:X09": {
    ask: "How would you talk about your own past projects in an interview?",
    detail:
      "This covers describing the problem, what you personally did and why, answering follow-up questions about what you considered and what went wrong, and tailoring the same true story to the company. Have you rehearsed this, and which parts feel hard?",
  },
};

const TS: Record<string, TopicQuestion> = {
  "TS:T01": {
    ask: "How well do you know how JavaScript compares and treats values?",
    detail:
      "This covers the difference between two and three equals signs, which values count as true or false, the difference between null, undefined and a missing property, and how JavaScript numbers and strings differ from Python's. Which of these do you know, and which feel new?",
  },
  "TS:T02": {
    ask: "How comfortable are you with variables, functions and closures in JavaScript?",
    detail:
      "This covers choosing const or let, writing functions and arrow functions, how a function remembers variables from where it was created, and what this refers to. What have you written, and which parts feel confusing?",
  },
  "TS:T03": {
    ask: "How do you work with objects, arrays, maps and sets in JavaScript?",
    detail:
      "This covers pulling values out and copying with destructuring and spread, transforming lists with map, filter and reduce, safely reading missing values, and choosing the right collection. Which of these do you use already, and which feel new?",
  },
  "TS:T04": {
    ask: "How do imports, npm and running code in Node or the browser work for you?",
    detail:
      "This covers importing and exporting between files, what package.json and lockfiles do, what runs in the browser versus Node, and the fact that TypeScript's types disappear before the code runs. What have you done, and which parts feel unclear?",
  },
  "TS:T05": {
    ask: "How do you handle errors and waiting for things in JavaScript?",
    detail:
      "This covers throwing and catching errors, the order in which code, promises and timers run, async and await, running tasks in parallel, and fetching data from a server and handling failure. What have you written, and which parts feel shaky?",
  },
  "TS:T06": {
    ask: "How do you describe the shape of data with TypeScript?",
    detail:
      "This covers deciding where to write types and where TypeScript can work them out, describing objects with interfaces and type aliases, typing functions, and reading compiler errors. Have you used TypeScript before, and which parts feel new?",
  },
  "TS:T07": {
    ask: "How do you handle values that could be one of several types in TypeScript?",
    detail:
      "This covers union types, checking a value to narrow what it can be, describing states like loading, success and error so none is forgotten, and why unknown is safer than any. What have you done with this, and which parts feel unfamiliar?",
  },
  "TS:T08": {
    ask: "Have you used TypeScript generics, and do you know what they're for?",
    detail:
      "This covers reading types like Array of T or Promise of T, writing a simple function that works for many types, and building new types from old ones with helpers such as Partial, Pick and Omit. Which of these have you used, and which feel new or unclear?",
  },
  "TS:T09": {
    ask: "How do you deal with data that comes from outside your TypeScript code?",
    detail:
      "This covers why types don't check what a server really sends, validating data at the edge with a library such as Zod, using types generated from a backend, and the risks of casts and any. What have you done, and which parts feel new?",
  },
  "TS:T10": {
    ask: "How comfortable are you building React components with props and JSX?",
    detail:
      "This covers writing components that take typed props, showing lists and conditional content, passing callbacks down, and why a component should give the same output for the same input. What have you built, and which parts feel shaky?",
  },
  "TS:T11": {
    ask: "How do you manage state and user input in React?",
    detail:
      "This covers keeping values with useState, updating lists and objects without changing the old ones, typing click and form events, controlled inputs, and why a state update may not show up straight away. What have you done, and which parts feel new?",
  },
  "TS:T12": {
    ask: "How do you use effects, data fetching and custom hooks in React?",
    detail:
      "This covers running code after a render and cleaning up after it, loading data with loading and error states, ignoring out-of-date requests, pulling logic into your own hook, and what a library like TanStack Query does for you. Which of these have you used?",
  },
  "TS:T13": {
    ask: "How do you build forms, routes and a tidy structure for a React app?",
    detail:
      "This covers checking form input and showing server errors, moving between pages with a router, organising a small app so others can navigate it, and sharing state through context. What have you built, and which parts feel unfamiliar?",
  },
  "TS:T14": {
    ask: "How do you set up, check and test a TypeScript project?",
    detail:
      "This covers running a Vite project, reading linter and type-check messages, writing unit tests with Vitest, and testing components with Testing Library the way a user would use them. Which of these have you done, and which feel new?",
  },
};

export const TOPIC_QUESTIONS: Readonly<Record<string, TopicQuestion>> = {
  ...PY,
  ...PE,
  ...TS,
};

/** The question for a topic key ("PY:T01"); a topic without an entry gets one
 * built from its name. */
export function topicQuestion(key: string, name: string): TopicQuestion {
  const entry = Object.hasOwn(TOPIC_QUESTIONS, key)
    ? TOPIC_QUESTIONS[key]
    : undefined;
  if (entry) return entry;
  const lower = name.charAt(0).toLowerCase() + name.slice(1);
  return {
    ask: `What do you already know about ${lower}?`,
    detail: "What have you used it for, and which parts feel new or unclear?",
  };
}
