/** The concise, objective-oriented prompt shown before a class. */
export interface TopicQuestion {
  /** One open-ended prompt naming the topic's main ideas; learners answer freely. */
  ask: string;
}

const PY: Record<string, TopicQuestion> = {
  "PY:T01": {
    ask: "What do you know about choosing data structures, runtime, correctness, and testing?",
  },
  "PY:T02": {
    ask: "What do you know about moving through lists, strings, and grids safely?",
  },
  "PY:T03": {
    ask: "What do dictionaries and sets help you remember, count, or find efficiently?",
  },
  "PY:T04": {
    ask: "When can two moving positions help with pairs or in-place changes?",
  },
  "PY:T05": {
    ask: "What do you know about growing and shrinking windows over lists or strings?",
  },
  "PY:T06": {
    ask: "How do stacks and queues differ, and what problems do they help solve?",
  },
  "PY:T07": {
    ask: "What do you know about reversing, splicing, and detecting cycles in linked lists?",
  },
  "PY:T08": {
    ask: "What do you know about binary-search boundaries, sorting, and merging ranges?",
  },
  "PY:T09": {
    ask: "How do recursion and backtracking work, and where does their complexity get tricky?",
  },
  "PY:T10": {
    ask: "What do you know about binary-tree terms, traversals, and search-tree ordering?",
  },
  "PY:T11": {
    ask: "How do heaps keep priorities, and when are they useful for top items or merging?",
  },
  "PY:T12": {
    ask: "How do you represent connections, search a graph, and find shortest paths?",
  },
  "PY:T13": {
    ask: "How do you break problems into smaller cases and reuse their answers?",
  },
  "PY:T14": {
    ask: "How do you decide if a greedy choice is safe, and recognize when it isn't?",
  },
  "PY:T15": {
    ask: "What do you know about bit operations, modular arithmetic, and range sums?",
  },
  "PY:T16": {
    ask: "How do you clarify, choose, implement, and test an interview solution?",
  },
};

const PE: Record<string, TopicQuestion> = {
  "PE:T01": {
    ask: "How do you turn a user problem into a small feature and define success?",
  },
  "PE:T02": {
    ask: "How do you choose success metrics, track events, and interpret A/B tests?",
  },
  "PE:T03": {
    ask: "How do you split work, handle uncertainty, estimate, and explain a plan?",
  },
  "PE:T04": {
    ask: "What happens from entering a web address to the page responding to a user?",
  },
  "PE:T05": {
    ask: "How do you decide component boundaries, state ownership, and data flow?",
  },
  "PE:T06": {
    ask: "How do you handle form validation, async states, and stale or repeated requests?",
  },
  "PE:T07": {
    ask: "How do you cache and refresh server data and keep optimistic updates consistent?",
  },
  "PE:T08": {
    ask: "How do you make interfaces usable with keyboards, screen readers, and translations?",
  },
  "PE:T09": {
    ask: "How do you measure a slow page and choose what to optimize?",
  },
  "PE:T10": {
    ask: "How do you shape APIs and data while handling errors, paging, and version changes?",
  },
  "PE:T11": {
    ask: "How do login, permissions, and tenant data isolation fit together?",
  },
  "PE:T12": {
    ask: "How do billing and external services handle delays, retries, or failures?",
  },
  "PE:T13": {
    ask: "What tests build confidence in user behavior, and how do you control flaky dependencies?",
  },
  "PE:T14": {
    ask: "How do you trace unfamiliar code, reproduce a bug, and isolate its cause?",
  },
  "PE:T15": {
    ask: "How do you distinguish a consequential bug from a style issue in code review?",
  },
  "PE:T16": {
    ask: "How do you roll features out safely and decide when to roll back?",
  },
  "PE:T17": {
    ask: "How do you detect production impact, choose a mitigation, and verify recovery?",
  },
  "PE:T18": {
    ask: "How do you design loading, empty, error, and recovery states?",
  },
  "PE:T19": {
    ask: "How do you connect a user need to UI, API, data, tests, and rollout?",
  },
  "PE:T20": {
    ask: "How do you verify AI-generated code, protect context, and own the final change?",
  },
  "PE:X01": {
    ask: "What trade-offs matter when sharing mobile code across platforms and offline use?",
  },
  "PE:X02": {
    ask: "How do onboarding experiments and funnel metrics show whether growth changes help?",
  },
  "PE:X03": {
    ask: "How do you evaluate an LLM feature's quality, cost, latency, and failure cases?",
  },
  "PE:X04": {
    ask: "What makes a shared component or design system useful across teams?",
  },
  "PE:X05": {
    ask: "How do auth, data sync, webhooks, and audit trails fit business integrations?",
  },
  "PE:X06": {
    ask: "What makes developer tools, APIs, SDKs, and docs reliable for their users?",
  },
  "PE:X07": {
    ask: "What do you know about responsive live editors, changing data, and multiple users?",
  },
  "PE:X08": {
    ask: "What do you understand about closures, this, promises, and small UI helpers?",
  },
  "PE:X09": {
    ask: "How do you explain your role, decisions, trade-offs, and learning from a project?",
  },
};

const TS: Record<string, TopicQuestion> = {
  "TS:T01": {
    ask: "What do you know about JavaScript equality, truthiness, and missing values?",
  },
  "TS:T02": {
    ask: "What do you know about const and let, functions, closures, and this?",
  },
  "TS:T03": {
    ask: "How do you choose JavaScript collections and transform or copy their data?",
  },
  "TS:T04": {
    ask: "What do you know about modules, npm, Node, browsers, and TypeScript at runtime?",
  },
  "TS:T05": {
    ask: "What do you know about errors, promises, async code, and request failures?",
  },
  "TS:T06": {
    ask: "How do you describe data and functions with TypeScript types?",
  },
  "TS:T07": {
    ask: "How do unions, narrowing, and explicit loading or error states work in TypeScript?",
  },
  "TS:T08": {
    ask: "What do TypeScript generics and utility types let you express?",
  },
  "TS:T09": {
    ask: "How do you validate external data and avoid unsafe casts in TypeScript?",
  },
  "TS:T10": {
    ask: "What do you know about React props, JSX, lists, and conditional rendering?",
  },
  "TS:T11": {
    ask: "How do you update React state and handle controlled inputs and events?",
  },
  "TS:T12": {
    ask: "What do you know about effects, stale requests, and custom data hooks in React?",
  },
  "TS:T13": {
    ask: "How do forms, routes, shared state, and app structure fit together in React?",
  },
  "TS:T14": {
    ask: "What do you know about TypeScript setup, type checks, and user-focused tests?",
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
  };
}
