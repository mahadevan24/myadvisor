import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildContext,
  initialWorkspace,
  needsCompaction,
  retrieve,
  makeEntry,
  isGenericTitle,
  isGreetingTitle,
  cleanTitle,
  deriveFallbackTitle,
  buildTitlePrompt,
  isGreeting,
  isCuratedBot,
  mergeBots,
  formatTodosContext,
  getTodoInstructions,
  stripTodoActionTags,
  parseTodoActions,
  applyTodoActions,
  findDuplicateTodo,
  normalizeTodoText,
  computeExpiresAt,
  formatLocalDate,
  formatLocalTime,
  getTodoDueStatus,
  isTodoDueToday,
  filterTodos,
  isProductivityBot,
  isChecklistSupportedBot,
  getGreetingInstruction,
  chunkDocument,
  retrieveFromDocuments,
  type Bot,
  type Chat,
  type Entry,
  type Todo,
  type TodoAction,
  type RagDocument,
} from "../src/lib/memory";
import { readStream } from "../src/lib/stream";
import { filterBotsByQuery, calculateDropdownPosition, CURATED_BOTS } from "../src/lib/curated-bots";
const chat: Chat = {
  id: "c",
  botId: "nova",
  title: "Neural networks",
  messages: [],
  summary: "",
  compactedCount: 0,
  updatedAt: 0,
};
test("retrieval isolates bots, filters unrelated entries and obeys budget", () => {
  const entries: Entry[] = ["nova", "cipher", "nova"].map((botId, i) => ({
    id: String(i),
    botId,
    chatId: String(i),
    title: i === 2 ? "Cooking" : "Neural networks",
    content: i === 2 ? "Pasta recipe" : "Neural networks ".repeat(100),
    updatedAt: 0,
  }));
  const result = retrieve(entries, "Explain neural networks", "nova", 100);
  assert.equal(result.length, 1);
  assert.equal(result[0].id, "0");
  assert.equal(result[0].content.length, 100);
});
test("context excludes compacted history, retains memory and bounds text", () => {
  const data = {
    ...chat,
    summary: "User prefers examples",
    compactedCount: 1,
    messages: [
      { id: "1", role: "user" as const, content: "forgotten raw history" },
      { id: "2", role: "user" as const, content: "a".repeat(35000) },
    ],
  };
  const { messages } = buildContext(data, initialWorkspace.bots[0], []);
  assert.ok(messages[0].content.includes(data.summary));
  assert.ok(!JSON.stringify(messages).includes("forgotten raw history"));
  assert.equal(messages[1].content.length, 26000);
});
test("compaction triggers only for a sufficiently long active history", () => {
  const data = {
    ...chat,
    messages: Array.from({ length: 8 }, (_, i) => ({
      id: String(i),
      role: "user" as const,
      content: "x".repeat(4000),
    })),
  };
  assert.ok(needsCompaction(data));
  assert.ok(!needsCompaction({ ...data, compactedCount: 5 }));
  assert.equal(makeEntry(data).chatId, data.id);
});
test("stream handles arbitrary byte boundaries and unicode", async () => {
  const wire =
    ': keepalive\n\ndata: {"choices":[{"delta":{"content":"Hello 🌱"}}]}\n\ndata: {"choices":[{"delta":{"content":" world"}}]}\n\ndata: [DONE]\n\n';
  const bytes = new TextEncoder().encode(wire);
  let updates = 0;
  const stream = new ReadableStream({
    start(c) {
      for (let i = 0; i < bytes.length; i += 3)
        c.enqueue(bytes.slice(i, i + 3));
      c.close();
    },
  });
  assert.equal(
    await readStream(new Response(stream), () => updates++),
    "Hello 🌱 world",
  );
  assert.equal(updates, 2);
});
test("stream reports truncation and provider errors", async () => {
  await assert.rejects(
    readStream(
      new Response('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n'),
      () => {},
    ),
    /interrupted/,
  );
  await assert.rejects(
    readStream(
      new Response('data: {"error":{"message":"Rate limited"}}\n\n'),
      () => {},
    ),
    /Rate limited/,
  );
});
test("stream accepts a final event without newline and stops at DONE", async () => {
  const text = 'data: {"choices":[{"delta":{"content":"OK"}}]}\n\ndata: [DONE]';
  assert.equal(await readStream(new Response(text), () => {}), "OK");
  let cancelled = false;
  const body = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(text + "\n\n")); }, cancel() { cancelled = true; } });
  assert.equal(await readStream(new Response(body), () => {}), "OK");
  assert.equal(cancelled, true);
});
test("stream extracts reasoning tokens from reasoning, reasoning_content, and thought variants", async () => {
  const wire =
    'data: {"choices":[{"delta":{"thought":"Step 1..."}}]}\n\n' +
    'data: {"choices":[{"delta":{"reasoning_content":" Step 2..."}}]}\n\n' +
    'data: {"choices":[{"delta":{"reasoning":" Step 3."}}]}\n\n' +
    'data: {"choices":[{"delta":{"text":"Full "}}]}\n\n' +
    'data: {"choices":[{"delta":{"content":"answer without cut."}}]}\n\n' +
    'data: [DONE]\n\n';
  let capturedReasoning = "";
  const result = await readStream(
    new Response(wire),
    () => {},
    (r) => { capturedReasoning = r; },
  );
  assert.equal(capturedReasoning, "Step 1... Step 2... Step 3.");
  assert.equal(result, "Full answer without cut.");
});
test("stream accepts terminal finish_reason without DONE and explains reasoning-only interruption", async () => {
  const wireWithStop =
    'data: {"choices":[{"delta":{"content":"Complete answer."},"finish_reason":"stop"}]}\n\n';
  assert.equal(await readStream(new Response(wireWithStop), () => {}), "Complete answer.");

  const wireReasoningOnly =
    'data: {"choices":[{"delta":{"reasoning":"Still thinking..."}}]}\n\n';
  await assert.rejects(
    readStream(new Response(wireReasoningOnly), () => {}),
    /thinking before an answer was produced/,
  );

  const wireEmpty = 'data: {"choices":[{"delta":{}}]}\n\n';
  await assert.rejects(
    readStream(new Response(wireEmpty), () => {}),
    /before any text was received/,
  );
});
test("many short messages trigger compaction before exceeding API message limits", () => {
  const data = { ...chat, messages: Array.from({ length: 90 }, (_, i) => ({ id: String(i), role: "user" as const, content: "hello" })) };
  assert.ok(needsCompaction(data));
  assert.ok(buildContext(data, initialWorkspace.bots[0], []).messages.length <= 80);
});
test("generic titles are identified and cleaned appropriately", () => {
  assert.ok(isGenericTitle("hi"));
  assert.ok(isGenericTitle("Hi!"));
  assert.ok(isGenericTitle("'hi'"));
  assert.ok(isGenericTitle("hello"));
  assert.ok(isGenericTitle("New conversation"));
  assert.ok(isGenericTitle(""));
  assert.ok(!isGenericTitle("Quantum Computing"));
  assert.ok(!isGenericTitle("Explain neural networks"));

  assert.ok(isGreetingTitle("hi"));
  assert.ok(isGreetingTitle("Friendly greeting"));
  assert.ok(isGreetingTitle("Conversation with Nova"));
  assert.ok(!isGreetingTitle("Quantum Computing"));

  assert.equal(cleanTitle('Title: "Quantum Computing 101"'), "Quantum Computing 101");
  assert.equal(cleanTitle('**Distributed Caches**'), "Distributed Caches");
  assert.equal(cleanTitle('hi', 'Discussion'), "Discussion");
  assert.equal(cleanTitle('', 'Discussion'), "Discussion");

  const prompt = buildTitlePrompt([
    { role: "user", content: "hi" },
    { role: "assistant", content: "Hello! How can I help?" },
  ]);
  assert.equal(prompt.length, 2);
  assert.ok(prompt[0].content.includes("gist"));
  assert.ok(prompt[1].content.includes("User: hi"));

  // makeEntry falls back from generic 'hi' title to substantive question or note
  const entryFromHi = makeEntry({
    ...chat,
    title: "hi",
    messages: [
      { id: "1", role: "user", content: "hi" },
      { id: "2", role: "assistant", content: "Hello!" },
      { id: "3", role: "user", content: "How does GPS work?" },
    ],
  });
  assert.equal(entryFromHi.title, "How does GPS work?");

  const entryFromPureHi = makeEntry({
    ...chat,
    title: "hi",
    messages: [
      { id: "1", role: "user", content: "hi" },
      { id: "2", role: "assistant", content: "Hello!" },
    ],
  });
  assert.equal(entryFromPureHi.title, "Conversation note");

  // cleanTitle rejects generic greeting titles like "Discussion with Elon Musk"
  assert.equal(cleanTitle("Discussion with Elon Musk", "Rocketry goals"), "Rocketry goals");
  assert.equal(cleanTitle("Conversation with Nova", "Neural nets"), "Neural nets");

  // deriveFallbackTitle generates unique, substantive titles from conversations
  const derivedSubstantive = deriveFallbackTitle([
    { role: "user", content: "hi" },
    { role: "assistant", content: "Good morning! What are your goals?" },
    { role: "user", content: "Complete FAA drone certification" },
  ], "Elon Musk");
  assert.equal(derivedSubstantive, "Complete FAA drone certification");

  const derivedMorning = deriveFallbackTitle([
    { role: "user", content: "morning pages" },
    { role: "assistant", content: "Let's be real about your goals." },
  ], "Elon Musk", 1700000000000);
  assert.ok(derivedMorning.startsWith("Morning check-in"));

  const derivedCheckIn = deriveFallbackTitle([
    { role: "user", content: "hi" },
    { role: "assistant", content: "Hello!" },
  ], "Elon Musk", 1700000000000);
  assert.ok(derivedCheckIn.startsWith("Check-in with Elon Musk"));
});

test("buildContext formats image and document attachments into multimodal content parts", () => {
  const data: Chat = {
    ...chat,
    messages: [
      {
        id: "1",
        role: "user",
        content: "Please inspect this screenshot and document",
        attachments: [
          {
            id: "att-1",
            name: "screenshot.png",
            type: "image/png",
            size: 1024,
            url: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==",
          },
          {
            id: "att-2",
            name: "report.pdf",
            type: "application/pdf",
            size: 2048,
            url: "data:application/pdf;base64,JVBERi0xLjQK",
          },
        ],
      },
    ],
  };

  const { messages } = buildContext(data, initialWorkspace.bots[0], []);
  assert.equal(messages.length, 2);
  const userMsg = messages[1];
  assert.ok(Array.isArray(userMsg.content));
  const parts = userMsg.content as any[];
  assert.equal(parts.length, 3);
  assert.equal(parts[0].type, "text");
  assert.equal(parts[0].text, "Please inspect this screenshot and document");
  assert.equal(parts[1].type, "image_url");
  assert.equal(parts[1].image_url.url, "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==");
  assert.equal(parts[2].type, "file");
  assert.equal(parts[2].file.filename, "report.pdf");
  assert.equal(parts[2].file.file_data, "data:application/pdf;base64,JVBERi0xLjQK");

  // Title prompt and makeEntry capture attachments when text is empty
  const titlePrompt = buildTitlePrompt(data.messages);
  assert.ok(titlePrompt[1].content.includes("[Attached: screenshot.png, report.pdf]"));

  const emptyTextChat: Chat = {
    ...chat,
    title: "hi",
    messages: [
      {
        id: "1",
        role: "user",
        content: "",
        attachments: [
          {
            id: "att-1",
            name: "contract.pdf",
            type: "application/pdf",
            size: 4096,
            url: "data:application/pdf;base64,JVBERi0=",
          },
        ],
      },
    ],
  };
  const entry = makeEntry(emptyTextChat);
  assert.equal(entry.title, "contract.pdf");
});

test("greeting detection identifies greetings and rejects substantive questions", () => {
  assert.ok(isGreeting("hi"));
  assert.ok(isGreeting("Hi!"));
  assert.ok(isGreeting("hi :)"));
  assert.ok(isGreeting("hello"));
  assert.ok(isGreeting("hey there"));
  assert.ok(isGreeting("hey Nova"));
  assert.ok(isGreeting("Good morning!"));
  assert.ok(isGreeting("Good morning Nova"));
  assert.ok(isGreeting("morning"));
  assert.ok(isGreeting("morning pages"));
  assert.ok(isGreeting("morning check in"));
  assert.ok(isGreeting("hi morning pages"));
  assert.ok(isGreeting("hi, how are you?"));
  assert.ok(isGreeting("hello, how's it going?"));
  assert.ok(isGreeting("what's up"));
  assert.ok(isGreeting("howdy"));

  assert.ok(!isGreeting("Explain neural networks"));
  assert.ok(!isGreeting("What else about neural networks?"));
  assert.ok(!isGreeting("hi can you write a python script for web scraping"));
  assert.ok(!isGreeting("hello I want advice on buying a house"));
  assert.ok(!isGreeting(""));
  assert.ok(!isGreeting(null));
  assert.ok(!isGreeting(undefined));
});

test("retrieval on greeting returns most recent bot entries for grounding life journey / progress", () => {
  const entries: Entry[] = [
    {
      id: "older-note",
      botId: "nova",
      chatId: "chat-1",
      title: "First job interview",
      content: "Discussed preparing for system design rounds",
      updatedAt: 1000,
    },
    {
      id: "newer-note",
      botId: "nova",
      chatId: "chat-2",
      title: "Half marathon training",
      content: "Hit 15km long run milestone this weekend",
      updatedAt: 5000,
    },
    {
      id: "other-bot-note",
      botId: "cipher",
      chatId: "chat-3",
      title: "Compiler architecture",
      content: "Wrote AST parser in Rust",
      updatedAt: 9000,
    },
  ];

  const results = retrieve(entries, "hi", "nova");
  assert.equal(results.length, 2);
  // Most recent first:
  assert.equal(results[0].id, "newer-note");
  assert.equal(results[0].title, "Half marathon training");
  assert.equal(results[1].id, "older-note");
  // Bot isolation:
  assert.ok(results.every((r) => r.botId === "nova"));
});

test("buildContext instructs only productivity and self-improvement bots to ask about goals, while other bots like Osho behave as they are", () => {
  const prodBot = CURATED_BOTS.find((b) => b.category === "Productivity and self-improvement")!;
  const oshoBot = CURATED_BOTS.find((b) => b.id === "osho")!;
  const elonBot = initialWorkspace.bots[0];

  assert.ok(isProductivityBot(prodBot));
  assert.equal(isProductivityBot(oshoBot), false);
  assert.equal(isProductivityBot(elonBot), false);

  const chatWithHi: Chat = {
    ...chat,
    botId: prodBot.id,
    messages: [{ id: "1", role: "user", content: "hi" }],
  };

  const entries: Entry[] = [
    {
      id: "journey-note",
      botId: prodBot.id,
      chatId: "prior-chat",
      title: "Career transition",
      content: "Transitioning to senior product engineering role",
      updatedAt: 2000,
    },
  ];

  // 1. Productivity bot receives the goal accountability greeting instruction
  const { messages: prodMessages, sources } = buildContext(chatWithHi, prodBot, entries);
  const prodSystemPrompt = prodMessages[0].content as string;

  assert.equal(sources.length, 1);
  assert.equal(sources[0].title, "Career transition");
  assert.ok(prodSystemPrompt.includes("RETRIEVED WIKI NOTES"));
  assert.ok(prodSystemPrompt.includes("Career transition"));
  assert.ok(prodSystemPrompt.includes("harsh in truth"));
  assert.ok(prodSystemPrompt.includes("goals"));
  assert.ok(prodSystemPrompt.includes("life journey"));

  // 2. Osho does NOT receive the goal accountability prompt and behaves as Osho
  const oshoChat: Chat = {
    ...chat,
    botId: oshoBot.id,
    messages: [{ id: "1", role: "user", content: "hi" }],
  };
  const { messages: oshoMessages } = buildContext(oshoChat, oshoBot, []);
  const oshoSystemPrompt = oshoMessages[0].content as string;

  assert.ok(oshoSystemPrompt.includes("You are Osho"));
  assert.ok(!oshoSystemPrompt.includes("When the user greets you"));
  assert.ok(!oshoSystemPrompt.includes("harsh in truth"));
  assert.ok(!oshoSystemPrompt.includes("Directly demand concrete updates on their ongoing goals"));
  assert.ok(!oshoSystemPrompt.includes("challenge them to state their primary goals"));
  assert.ok(!oshoSystemPrompt.includes("what they promised to achieve versus what they actually did"));

  // 3. Elon Musk behaves naturally without goal interrogation
  const elonChat: Chat = {
    ...chat,
    botId: elonBot.id,
    messages: [{ id: "1", role: "user", content: "hi" }],
  };
  const { messages: elonMessages } = buildContext(elonChat, elonBot, []);
  const elonSystemPrompt = elonMessages[0].content as string;

  assert.ok(elonSystemPrompt.includes("You are Elon Musk"));
  assert.ok(!elonSystemPrompt.includes("When the user greets you"));
  assert.ok(!elonSystemPrompt.includes("harsh in truth"));
  assert.ok(!elonSystemPrompt.includes("Directly demand concrete updates on their ongoing goals"));
  assert.ok(!elonSystemPrompt.includes("challenge them to state their primary goals"));
});

test("buildContext includes current date, time, and year in temporal context", () => {
  const fixedDate = new Date("2026-11-12T16:00:00Z");
  const { messages } = buildContext(chat, initialWorkspace.bots[0], [], fixedDate);
  const systemPrompt = messages[0].content as string;

  assert.ok(systemPrompt.includes("CURRENT DATE & TIME"));
  assert.ok(systemPrompt.includes("2026"));
  assert.ok(systemPrompt.includes("November"));
});

test("curated bot collection includes all requested mentor categories and valid attributes", () => {
  const { BOT_CATEGORIES, CURATED_BOTS } = require("../src/lib/curated-bots");

  assert.ok(Array.isArray(CURATED_BOTS));
  assert.ok(CURATED_BOTS.length >= 26);

  const categories = new Set(CURATED_BOTS.map((b: any) => b.category));
  for (const cat of BOT_CATEGORIES) {
    assert.ok(categories.has(cat), `Missing expected category: ${cat}`);
  }

  const expectedNames = [
    "Steve Jobs",
    "Jeff Bezos",
    "Warren Buffett & Charlie Munger",
    "Naval Ravikant",
    "Paul Graham",
    "Peter Thiel",
    "Ray Dalio",
    "Tim Ferriss",
    "James Clear",
    "Cal Newport",
    "David Goggins",
    "Jocko Willink",
    "Marcus Aurelius",
    "Socrates",
    "Buddha & Thich Nhat Hanh",
    "Viktor Frankl",
    "Abraham Lincoln",
    "Nelson Mandela",
    "Winston Churchill",
    "Dale Carnegie",
    "Albert Einstein",
    "Richard Feynman",
    "Charlie Munger",
    "Arnold Schwarzenegger",
    "Andrew Huberman",
    "Osho",
    "Eckhart Tolle",
  ];

  for (const name of expectedNames) {
    const found = CURATED_BOTS.find((b: any) => b.name === name);
    assert.ok(found, `Expected mentor bot ${name} not found`);
    assert.ok(found.instructions.length > 20);
    assert.ok(found.category);
    assert.ok(found.color);
    assert.ok(found.symbol);
  }
});

test("mergeBots preserves custom imported bots and avoids losing bots during cloud sync", () => {
  const customBot1: Bot = {
    id: "bot-custom-1",
    name: "System Architect",
    category: "Engineering",
    description: "Cloud and distributed systems design",
    instructions: "Think in distributed systems terms.",
    model: "openai/gpt-4o-mini",
    color: "purple",
    symbol: "⚙",
  };
  const customBot2: Bot = {
    id: "bot-custom-2",
    name: "Writing Coach",
    category: "Creativity",
    description: "Helps write clear essays",
    instructions: "Focus on clarity and economy of words.",
    model: "openai/gpt-4o-mini",
    color: "peach",
    symbol: "✎",
  };

  assert.equal(isCuratedBot(customBot1), false);
  assert.equal(isCuratedBot(initialWorkspace.bots[0]), true);

  // Simulate an older cloud saved state with only default bots
  const savedCloudBots = [initialWorkspace.bots[0]];
  // Local state with imported bots
  const localBots = [...initialWorkspace.bots, customBot1];

  const merged = mergeBots(savedCloudBots, localBots);
  assert.ok(merged.some((b) => b.id === "bot-custom-1"));
  assert.ok(merged.some((b) => b.id === "elon-musk"));
  assert.ok(merged.some((b) => b.name === "Steve Jobs"));

  // Merging another imported bot list keeps both custom bots
  const mergedWithMore = mergeBots(merged, [customBot2]);
  assert.ok(mergedWithMore.some((b) => b.id === "bot-custom-1"));
  assert.ok(mergedWithMore.some((b) => b.id === "bot-custom-2"));
  // No duplicates
  const names = mergedWithMore.map((b) => b.name.toLowerCase());
  assert.equal(names.length, new Set(names).size);
});

test("mergeBots respects deletedBotIds and prevents resurrecting deleted default bots like Nova and Echo", () => {
  const customBot: Bot = {
    id: "bot-custom-3",
    name: "Strategy Mentor",
    category: "Strategy",
    description: "Business strategy advisor",
    instructions: "Think in terms of moats and competitive advantages.",
    model: "openai/gpt-4o-mini",
    color: "amber",
    symbol: "♟",
  };

  // User deleted Nova and Echo
  const deletedIds = ["nova", "echo"];
  const currentBots = [customBot];
  const cloudBots = [customBot, initialWorkspace.bots[0]]; // cloud had nova from earlier

  const merged = mergeBots(cloudBots, currentBots, deletedIds);
  assert.ok(!merged.some((b) => b.id === "nova"), "Nova must not be present when deleted");
  assert.ok(!merged.some((b) => b.id === "echo"), "Echo must not be present when deleted");
  assert.ok(merged.some((b) => b.id === "bot-custom-3"), "Custom bot must be preserved");
});

test("default Elon Musk bot uses google/gemini-flash-latest and updates legacy gpt-4o-mini", () => {
  const elonDefault = initialWorkspace.bots.find((b) => b.id === "elon-musk");
  assert.ok(elonDefault, "Elon Musk must exist in initialWorkspace");
  assert.equal(elonDefault.model, "google/gemini-flash-latest");

  // If a legacy cached workspace had elon-musk on openai/gpt-4o-mini, mergeBots upgrades it
  const legacyElon: Bot = {
    ...elonDefault,
    model: "openai/gpt-4o-mini",
  };
  const merged = mergeBots([legacyElon], []);
  const mergedElon = merged.find((b) => b.id === "elon-musk");
  assert.ok(mergedElon);
  assert.equal(mergedElon.model, "google/gemini-flash-latest");
});

test("context management bounds token usage by trimming heavy attachments on older turns", () => {
  const multiTurnChat: Chat = {
    ...chat,
    messages: [
      {
        id: "msg-1",
        role: "user",
        content: "Here is an earlier diagram",
        attachments: [
          {
            id: "att-old",
            name: "huge-arch.png",
            type: "image/png",
            size: 500000,
            url: "data:image/png;base64," + "A".repeat(10000),
          },
        ],
      },
      {
        id: "msg-2",
        role: "assistant",
        content: "I see the architecture diagram.",
      },
      {
        id: "msg-3",
        role: "user",
        content: "Now check this latest wireframe",
        attachments: [
          {
            id: "att-latest",
            name: "wireframe.png",
            type: "image/png",
            size: 1000,
            url: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==",
          },
        ],
      },
    ],
  };

  const { messages } = buildContext(multiTurnChat, initialWorkspace.bots[0], []);
  assert.equal(messages.length, 4); // System + 3 messages

  // Older turn (msg-1) should have lightweight string reference, not the 10,000 char base64 payload
  const olderMsg = messages[1];
  assert.equal(typeof olderMsg.content, "string");
  assert.ok((olderMsg.content as string).includes("[Attached: huge-arch.png]"));
  assert.ok(!(olderMsg.content as string).includes("data:image/png;base64"));

  // Latest turn (msg-3) should have full multimodal parts
  const latestMsg = messages[3];
  assert.ok(Array.isArray(latestMsg.content));
  const parts = latestMsg.content as any[];
  assert.ok(parts.some((p) => p.type === "image_url"));
});

test("formatTodosContext formats checklist items and completed status correctly", () => {
  assert.ok(formatTodosContext([]).includes("(No action items"));

  const sampleTodos: Todo[] = [
    {
      id: "t1",
      text: "Calculate nozzle heat dissipation",
      completed: false,
      createdAt: 1000,
      sourceBotName: "Elon Musk",
    },
    {
      id: "t2",
      text: "Draft weekly reflection",
      completed: true,
      createdAt: 900,
      completedAt: 950,
    },
  ];

  const formatted = formatTodosContext(sampleTodos);
  assert.ok(formatted.includes('- [ ] (id: "t1") Calculate nozzle heat dissipation (from Elon Musk) [PENDING]'));
  assert.ok(formatted.includes('- [x] (id: "t2") Draft weekly reflection [COMPLETED]'));
});

test("parseTodoActions extracts XML and code block actions and cleans text", () => {
  const rawWithXml = `Great analysis! Let's do this next:
<todo_action action="add" text="Test thermal limits of battery cells" />
Let me know when you finish.`;

  const parsed1 = parseTodoActions(rawWithXml);
  assert.equal(parsed1.actions.length, 1);
  assert.equal(parsed1.actions[0].action, "add");
  assert.equal(parsed1.actions[0].text, "Test thermal limits of battery cells");
  assert.ok(!parsed1.cleaned.includes("<todo_action"));
  assert.ok(parsed1.cleaned.includes("Great analysis!"));

  const rawWithCodeBlock = `Here is the plan:
\`\`\`todo_action
{"action": "complete", "id": "t1"}
\`\`\`
Moving to step 2.`;

  const parsed2 = parseTodoActions(rawWithCodeBlock);
  assert.equal(parsed2.actions.length, 1);
  assert.equal(parsed2.actions[0].action, "complete");
  assert.equal(parsed2.actions[0].id, "t1");
  assert.ok(!parsed2.cleaned.includes("todo_action"));
});

test("stripTodoActionTags removes raw or partial tags without corrupting markdown", () => {
  const full = "Hello world <todo_action action=\"add\" text=\"Task\" /> more text";
  assert.equal(stripTodoActionTags(full), "Hello world  more text");

  const streamingPartial = "Hello world <todo_action action=\"add\" text=";
  assert.equal(stripTodoActionTags(streamingPartial), "Hello world");
});

test("applyTodoActions correctly handles add, complete, update, delete", () => {
  const initial: Todo[] = [
    { id: "todo_1", text: "Original task", completed: false, createdAt: 100 },
  ];

  // Add
  const addResult = applyTodoActions(
    initial,
    [{ action: "add", text: "New priority task" }],
    { id: "elon-musk", name: "Elon Musk" },
    "chat_1",
  );
  assert.equal(addResult.nextTodos.length, 2);
  assert.equal(addResult.nextTodos[0].text, "New priority task");
  assert.equal(addResult.nextTodos[0].sourceBotName, "Elon Musk");
  assert.equal(addResult.nextTodos[0].completed, false);

  // Complete
  const completeResult = applyTodoActions(addResult.nextTodos, [
    { action: "complete", id: "todo_1" },
  ]);
  const completedItem = completeResult.nextTodos.find((t) => t.id === "todo_1");
  assert.ok(completedItem);
  assert.equal(completedItem.completed, true);
  assert.ok(completedItem.completedAt);

  // Update
  const updateResult = applyTodoActions(completeResult.nextTodos, [
    { action: "update", id: "todo_1", text: "Updated task description" },
  ]);
  const updatedItem = updateResult.nextTodos.find((t) => t.id === "todo_1");
  assert.ok(updatedItem);
  assert.equal(updatedItem.text, "Updated task description");

  // Delete
  const deleteResult = applyTodoActions(updateResult.nextTodos, [
    { action: "delete", id: "todo_1" },
  ]);
  assert.equal(deleteResult.nextTodos.length, 1);
  assert.ok(!deleteResult.nextTodos.some((t) => t.id === "todo_1"));
});

test("buildContext includes checklist context, instructions, and persona guidelines", () => {
  const elonBot = initialWorkspace.bots.find((b) => b.id === "elon-musk") || initialWorkspace.bots[0];
  const sampleTodos: Todo[] = [
    { id: "td1", text: "Ship MVP v1", completed: true, createdAt: 100 },
    { id: "td2", text: "Reduce cycle time by 50%", completed: false, createdAt: 200 },
  ];

  const testChat: Chat = {
    id: "chat_goal",
    botId: elonBot.id,
    title: "Launch planning",
    messages: [{ id: "m1", role: "user", content: "What is my next priority?" }],
    summary: "",
    compactedCount: 0,
    updatedAt: Date.now(),
  };

  const { messages } = buildContext(testChat, elonBot, [], new Date(), sampleTodos);
  const sys = messages[0].content as string;

  // Bot prompt knows about current todos and completed status
  assert.ok(sys.includes("CURRENT USER CHECKLIST / TODOS:"));
  assert.ok(sys.includes('- [x] (id: "td1") Ship MVP v1 [COMPLETED]'));
  assert.ok(sys.includes('- [ ] (id: "td2") Reduce cycle time by 50% [PENDING]'));

  // Includes persona guidelines for Elon Musk vs Osho
  assert.ok(sys.includes("Elon Musk"));
  assert.ok(sys.includes("Osho"));
  assert.ok(sys.includes("<todo_action action="));
});

test("isChecklistSupportedBot restricts checklist to business and productivity bots", () => {
  const businessBot = CURATED_BOTS.find((b) => b.id === "steve-jobs")!;
  const productivityBot = CURATED_BOTS.find((b) => b.id === "james-clear")!;
  const spiritualityBot = CURATED_BOTS.find((b) => b.id === "osho")!;
  const philosophyBot = CURATED_BOTS.find((b) => b.id === "marcus-aurelius")!;
  const scienceBot = CURATED_BOTS.find((b) => b.id === "richard-feynman")!;

  assert.equal(isChecklistSupportedBot(businessBot), true);
  assert.equal(isChecklistSupportedBot(productivityBot), true);
  assert.equal(isChecklistSupportedBot(spiritualityBot), false);
  assert.equal(isChecklistSupportedBot(philosophyBot), false);
  assert.equal(isChecklistSupportedBot(scienceBot), false);
  assert.equal(isChecklistSupportedBot(null), false);
  assert.equal(isChecklistSupportedBot(undefined), false);

  // Custom bots by category name
  assert.equal(isChecklistSupportedBot({ category: "Business and entrepreneurship" }), true);
  assert.equal(isChecklistSupportedBot({ category: "Productivity and self-improvement" }), true);
  assert.equal(isChecklistSupportedBot({ category: "Mindset and philosophy" }), false);
  assert.equal(isChecklistSupportedBot({ category: "Spirituality" }), false);
});

test("buildContext excludes checklist context and instructions for other bots", () => {
  const oshoBot = CURATED_BOTS.find((b) => b.id === "osho")!;
  const sampleTodos: Todo[] = [
    { id: "td1", text: "Ship MVP v1", completed: true, createdAt: 100 },
  ];

  const testChat: Chat = {
    id: "chat_meditation",
    botId: oshoBot.id,
    title: "Meditation inquiry",
    messages: [{ id: "m1", role: "user", content: "How do I cultivate presence?" }],
    summary: "",
    compactedCount: 0,
    updatedAt: Date.now(),
  };

  const { messages } = buildContext(testChat, oshoBot, [], new Date(), sampleTodos);
  const sys = messages[0].content as string;

  assert.ok(!sys.includes("CURRENT USER CHECKLIST / TODOS:"));
  assert.ok(!sys.includes("CHECKLIST / TODO MANAGEMENT INTEGRATION:"));
  assert.ok(!sys.includes("<todo_action action="));
});

test("computeExpiresAt and getTodoDueStatus accurately compute expiry and identify expired yesterday / due today", () => {
  const baseNow = new Date("2026-11-13T12:00:00");

  const expTomorrow = computeExpiresAt("2026-11-14", "18:00", baseNow);
  assert.ok(expTomorrow > baseNow.getTime());

  // Todo expired yesterday
  const yesterdayTodo: Todo = {
    id: "td-yesterday",
    text: "Submit financial report",
    completed: false,
    createdAt: 1000,
    dueDate: "2026-11-12",
    dueTime: "17:00",
    expiresAt: computeExpiresAt("2026-11-12", "17:00", baseNow),
  };
  const statusYesterday = getTodoDueStatus(yesterdayTodo, baseNow);
  assert.equal(statusYesterday.status, "expired");
  assert.equal(statusYesterday.isOverdue, true);
  assert.ok(statusYesterday.label.includes("yesterday"));

  // Todo due today (future time today)
  const todayTodo: Todo = {
    id: "td-today",
    text: "Review landing page",
    completed: false,
    createdAt: 2000,
    dueDate: "2026-11-13",
    dueTime: "18:00",
    expiresAt: computeExpiresAt("2026-11-13", "18:00", baseNow),
  };
  const statusToday = getTodoDueStatus(todayTodo, baseNow);
  assert.equal(statusToday.status, "due-today");
  assert.equal(statusToday.isOverdue, false);
  assert.ok(statusToday.label.includes("Due today"));

  // Todo due today but time passed (expired today)
  const todayPastTodo: Todo = {
    id: "td-today-past",
    text: "Morning standup notes",
    completed: false,
    createdAt: 2000,
    dueDate: "2026-11-13",
    dueTime: "09:00",
    expiresAt: computeExpiresAt("2026-11-13", "09:00", baseNow),
  };
  const statusTodayPast = getTodoDueStatus(todayPastTodo, baseNow);
  assert.equal(statusTodayPast.status, "expired");
  assert.equal(statusTodayPast.isOverdue, true);
  assert.ok(statusTodayPast.label.includes("Expired today"));

  // Todo completed
  const completedTodo: Todo = {
    ...yesterdayTodo,
    completed: true,
    completedAt: baseNow.getTime(),
  };
  const statusCompleted = getTodoDueStatus(completedTodo, baseNow);
  assert.equal(statusCompleted.status, "completed");
  assert.equal(statusCompleted.isOverdue, false);
});

test("formatTodosContext formats deadlines and highlights expired yesterday and due today tasks for questioning", () => {
  const baseNow = new Date("2026-11-13T14:00:00");
  const todos: Todo[] = [
    {
      id: "t-yest",
      text: "Finalize supplier agreement",
      completed: false,
      createdAt: 100,
      dueDate: "2026-11-12",
      dueTime: "18:00",
      expiresAt: computeExpiresAt("2026-11-12", "18:00", baseNow),
      sourceBotName: "Elon Musk",
    },
    {
      id: "t-today",
      text: "Deploy v2 beta build",
      completed: false,
      createdAt: 200,
      dueDate: "2026-11-13",
      dueTime: "20:00",
      expiresAt: computeExpiresAt("2026-11-13", "20:00", baseNow),
      sourceBotName: "Steve Jobs",
    },
  ];

  const ctx = formatTodosContext(todos, baseNow);

  // Must highlight expired yesterday under alert section for immediate questioning
  assert.ok(ctx.includes("[OVERDUE / EXPIRED TASKS - QUESTION USER IMMEDIATELY]"));
  assert.ok(ctx.includes('Finalize supplier agreement" [EXPIRED YESTERDAY AT 18:00]'));

  // Must highlight due today
  assert.ok(ctx.includes("[TASKS DUE TODAY]"));
  assert.ok(ctx.includes('Deploy v2 beta build" [DUE TODAY AT 20:00]'));

  // Items lines must show due date and time
  assert.ok(ctx.includes('Due: 2026-11-12 18:00'));
  assert.ok(ctx.includes('Due: 2026-11-13 20:00'));
});

test("parseTodoActions parses dueDate, dueTime, due, and code blocks with deadlines", () => {
  const xml = `Sure thing, let's track this:
<todo_action action="add" text="Ship telemetry module" dueDate="2026-11-15" dueTime="16:30" />
and I'll push the deadline for the other task:
<todo_action action="update" id="td-1" dueDate="2026-11-16" dueTime="10:00" />`;

  const parsed = parseTodoActions(xml);
  assert.equal(parsed.actions.length, 2);
  assert.equal(parsed.actions[0].action, "add");
  assert.equal(parsed.actions[0].text, "Ship telemetry module");
  assert.equal(parsed.actions[0].dueDate, "2026-11-15");
  assert.equal(parsed.actions[0].dueTime, "16:30");

  assert.equal(parsed.actions[1].action, "update");
  assert.equal(parsed.actions[1].id, "td-1");
  assert.equal(parsed.actions[1].dueDate, "2026-11-16");
  assert.equal(parsed.actions[1].dueTime, "10:00");

  // Combined due attribute
  const combinedXml = `<todo_action action="add" text="Sync with design team" due="2026-11-14 15:00" />`;
  const parsedCombined = parseTodoActions(combinedXml);
  assert.equal(parsedCombined.actions[0].dueDate, "2026-11-14");
  assert.equal(parsedCombined.actions[0].dueTime, "15:00");

  // Code block JSON with deadlines
  const codeBlock = `\`\`\`todo_action
{"action": "add", "text": "Run stress test", "dueDate": "2026-11-17", "dueTime": "12:00"}
\`\`\``;
  const parsedCode = parseTodoActions(codeBlock);
  assert.equal(parsedCode.actions[0].dueDate, "2026-11-17");
  assert.equal(parsedCode.actions[0].dueTime, "12:00");
});

test("applyTodoActions assigns expiry date/time and updates deadlines", () => {
  const baseNow = new Date("2026-11-13T10:00:00");

  // Adding with explicit deadline
  const res1 = applyTodoActions(
    [],
    [{ action: "add", text: "Bench test thruster", dueDate: "2026-11-14", dueTime: "17:00" }],
    { id: "elon-musk", name: "Elon Musk" },
    "chat-1",
    baseNow,
  );
  assert.equal(res1.nextTodos.length, 1);
  assert.equal(res1.nextTodos[0].dueDate, "2026-11-14");
  assert.equal(res1.nextTodos[0].dueTime, "17:00");
  assert.ok(typeof res1.nextTodos[0].expiresAt === "number");

  // Adding without deadline defaults to today at 23:59
  const res2 = applyTodoActions(
    res1.nextTodos,
    [{ action: "add", text: "Quick check" }],
    undefined,
    undefined,
    baseNow,
  );
  assert.equal(res2.nextTodos.length, 2);
  assert.equal(res2.nextTodos[0].dueDate, formatLocalDate(baseNow));
  assert.equal(res2.nextTodos[0].dueTime, "23:59");
  assert.ok(typeof res2.nextTodos[0].expiresAt === "number");

  // Updating deadline
  const todoId = res1.nextTodos[0].id;
  const res3 = applyTodoActions(
    res2.nextTodos,
    [{ action: "update", id: todoId, dueDate: "2026-11-18", dueTime: "14:00" }],
    undefined,
    undefined,
    baseNow,
  );
  const updated = res3.nextTodos.find((t) => t.id === todoId);
  assert.ok(updated);
  assert.equal(updated.dueDate, "2026-11-18");
  assert.equal(updated.dueTime, "14:00");
  assert.equal(updated.text, "Bench test thruster");
});

test("buildContext instructs bots to question user on expired / yesterday's tasks and update checklist in real time", () => {
  const elonBot = initialWorkspace.bots.find((b) => b.id === "elon-musk") || initialWorkspace.bots[0];
  const baseNow = new Date("2026-11-13T10:00:00");
  const testChat: Chat = {
    id: "c1",
    botId: elonBot.id,
    title: "Project Orion",
    messages: [{ id: "m1", role: "user", content: "Good morning Elon" }],
    summary: "",
    compactedCount: 0,
    updatedAt: Date.now(),
  };
  const todos: Todo[] = [
    {
      id: "td-overdue",
      text: "Complete orbital trajectory simulation",
      completed: false,
      createdAt: 100,
      dueDate: "2026-11-12",
      dueTime: "18:00",
      expiresAt: computeExpiresAt("2026-11-12", "18:00", baseNow),
    },
  ];

  const { messages } = buildContext(testChat, elonBot, [], baseNow, todos);
  const sys = messages[0].content as string;

  // Prompts bot with the expired yesterday task
  assert.ok(sys.includes("OVERDUE / EXPIRED TASKS - QUESTION USER IMMEDIATELY"));
  assert.ok(sys.includes("Complete orbital trajectory simulation"));
  assert.ok(sys.includes("EXPIRED YESTERDAY AT 18:00"));

  // Instructions specifically tell bot to question on deadlines and update in real-time
  assert.ok(sys.includes("QUESTIONING AND ACCOUNTABILITY ON DUE/EXPIRED TODOS"));
  assert.ok(sys.includes("REAL-TIME CONVERSATIONAL CHECKLIST UPDATES (ANY TIME OF DAY)"));
});

test("calculateDropdownPosition prevents overflowing top and clamps height to safe area", () => {
  // Scenario 1: Short viewport (300px), composer at bottom (rectTop: 240, rectBottom: 280), header at 50px
  // In the user's issue, the dialog was overflowing the top of the viewport because space was miscalculated
  const shortResult = calculateDropdownPosition({
    rectTop: 240,
    rectBottom: 280,
    headerBottom: 50,
    windowHeight: 300,
  });

  // safeSpaceAbove = 240 - 8 - (50 + 10) = 172
  // safeSpaceBelow = (300 - 16) - (280 + 8) = -4 -> 0
  // Direction must be up, and maxHeight must not exceed safeSpaceAbove (172)
  assert.equal(shortResult.direction, "up");
  assert.ok(shortResult.maxHeight <= 172, `maxHeight ${shortResult.maxHeight} should be <= 172`);
  // Top edge of dropdown in viewport = (rectTop - 8) - maxHeight = 232 - maxHeight
  // It must strictly be >= headerBottom + 10 (60)
  const topEdge = 240 - 8 - shortResult.maxHeight;
  assert.ok(topEdge >= 60, `topEdge ${topEdge} should be >= safe top boundary 60`);

  // Scenario 2: Normal tall viewport (800px), composer at bottom (rectTop: 720, rectBottom: 760)
  const tallResult = calculateDropdownPosition({
    rectTop: 720,
    rectBottom: 760,
    headerBottom: 50,
    windowHeight: 800,
  });
  assert.equal(tallResult.direction, "up");
  assert.ok(tallResult.maxHeight <= 380);
  assert.ok(720 - 8 - tallResult.maxHeight >= 60);

  // Scenario 3: Composer near top of screen (rectTop: 100, rectBottom: 140, windowHeight: 800)
  // Space above is cramped, space below is abundant -> should drop down
  const downResult = calculateDropdownPosition({
    rectTop: 100,
    rectBottom: 140,
    headerBottom: 50,
    windowHeight: 800,
  });
  assert.equal(downResult.direction, "down");
  assert.ok(downResult.maxHeight <= 380);
  // Bottom edge = rectBottom + 8 + maxHeight <= windowHeight - 16
  assert.ok(140 + 8 + downResult.maxHeight <= 800 - 16);
});

test("filterBotsByQuery filters by bot name, description, category, and model", () => {
  const grouped: Record<string, Bot[]> = {
    "Business and entrepreneurship": [
      CURATED_BOTS.find((b) => b.id === "steve-jobs")!,
      CURATED_BOTS.find((b) => b.id === "jeff-bezos")!,
      CURATED_BOTS.find((b) => b.id === "elon-musk")!,
    ],
    "Spirituality": [
      CURATED_BOTS.find((b) => b.id === "osho")!,
      CURATED_BOTS.find((b) => b.id === "eckhart-tolle")!,
    ],
  };

  // Empty query returns all bots grouped
  const all = filterBotsByQuery(grouped, "");
  assert.equal(Object.keys(all).length, 2);

  // Search by bot name (case-insensitive)
  const jobs = filterBotsByQuery(grouped, "steve");
  assert.equal(Object.keys(jobs).length, 1);
  assert.equal(jobs["Business and entrepreneurship"].length, 1);
  assert.equal(jobs["Business and entrepreneurship"][0].name, "Steve Jobs");

  // Search by category name
  const spirit = filterBotsByQuery(grouped, "spirituality");
  assert.equal(Object.keys(spirit).length, 1);
  assert.equal(spirit["Spirituality"].length, 2);

  // Search by bot description
  const now = filterBotsByQuery(grouped, "inner stillness");
  assert.equal(Object.keys(now).length, 1);
  assert.equal(now["Spirituality"][0].name, "Eckhart Tolle");

  // Search with no match
  const none = filterBotsByQuery(grouped, "nonexistentxyz123");
  assert.equal(Object.keys(none).length, 0);
});

test("chunkDocument creates single chunk for short docs and splits long docs", () => {
  const shortDoc: RagDocument = {
    id: "doc1",
    name: "short.txt",
    content: "This is a quick note about architecture.",
    size: 40,
    uploadedAt: Date.now(),
  };
  const shortChunks = chunkDocument(shortDoc);
  assert.equal(shortChunks.length, 1);
  assert.equal(shortChunks[0].content, shortDoc.content);
  assert.equal(shortChunks[0].chunkIndex, 0);
  assert.equal(shortChunks[0].totalChunks, 1);

  const longContent = Array.from({ length: 15 }, (_, i) => `Paragraph ${i + 1}: Information about section ${i + 1}. ` + "Details and sentences. ".repeat(8)).join("\n\n");
  const longDoc: RagDocument = {
    id: "doc2",
    name: "large_spec.md",
    content: longContent,
    size: longContent.length,
    uploadedAt: Date.now(),
  };
  const chunks = chunkDocument(longDoc, 600);
  assert.ok(chunks.length > 2);
  assert.equal(chunks[0].docName, "large_spec.md");
  assert.equal(chunks[0].totalChunks, chunks.length);
  assert.equal(chunks[0].chunkIndex, 0);
});

test("retrieveFromDocuments matches keywords, ranks by relevance, and respects active status", () => {
  const docs: RagDocument[] = [
    {
      id: "doc_arch",
      name: "system_architecture.md",
      content: "The backend uses PostgreSQL for relational data and Redis for real-time caching and session management.",
      size: 105,
      uploadedAt: 1000,
      enabled: true,
    },
    {
      id: "doc_ai",
      name: "ai_models.txt",
      content: "All bots utilize OpenRouter models with streaming SSE. RAG retrieves document chunks into system prompts.",
      size: 110,
      uploadedAt: 2000,
      enabled: true,
    },
    {
      id: "doc_disabled",
      name: "confidential_archive.txt",
      content: "PostgreSQL database credentials and sensitive access keys.",
      size: 60,
      uploadedAt: 3000,
      enabled: false,
    },
  ];

  // Retrieve matching architecture
  const res1 = retrieveFromDocuments(docs, "What database is used for caching in our architecture?");
  assert.ok(res1.length > 0);
  assert.equal(res1[0].docId, "doc_arch");
  assert.ok(res1[0].content.includes("Redis"));

  // Disabled doc should NOT be retrieved even if it matches keywords
  const resDisabled = retrieveFromDocuments(docs, "confidential archive access keys");
  assert.ok(!resDisabled.some((r) => r.docId === "doc_disabled"));

  // Greetings should return empty results
  const resGreeting = retrieveFromDocuments(docs, "hello how are you");
  assert.equal(resGreeting.length, 0);

  // Broad query about files should surface document overviews
  const resMeta = retrieveFromDocuments(docs, "What is in my uploaded files?");
  assert.ok(resMeta.length > 0);
});

test("buildContext injects retrieved RAG document context across any bot persona", () => {
  const docs: RagDocument[] = [
    {
      id: "doc_policy",
      name: "company_policy.md",
      content: "Remote employees receive a $500 monthly wellness stipend and unlimited paid time off for volunteering.",
      size: 115,
      uploadedAt: 1000,
      enabled: true,
    },
  ];

  const testChat: Chat = {
    id: "chat_rag",
    botId: "cipher",
    title: "Company questions",
    messages: [
      { id: "m1", role: "user", content: "What is the wellness stipend policy according to company docs?" },
    ],
    summary: "",
    compactedCount: 0,
    updatedAt: Date.now(),
  };

  const cipherBot = initialWorkspace.bots.find((b) => b.id === "cipher") || initialWorkspace.bots[0];
  const { messages, ragSources } = buildContext(testChat, cipherBot, [], new Date(), [], docs);

  assert.ok(ragSources && ragSources.length > 0);
  assert.equal(ragSources[0].docName, "company_policy.md");

  const systemPrompt = messages[0].content as string;
  assert.ok(systemPrompt.includes("RETRIEVED KNOWLEDGE BASE DOCUMENTS (RAG)"));
  assert.ok(systemPrompt.includes("company_policy.md"));
  assert.ok(systemPrompt.includes("$500 monthly wellness stipend"));
});

test("isTodoDueToday and filterTodos isolate tasks due today including earlier-today and completed tasks", () => {
  const baseNow = new Date("2026-11-13T14:00:00");
  const dueLaterToday: Todo = {
    id: "t-later-today",
    text: "Finish architecture review",
    completed: false,
    createdAt: 100,
    dueDate: "2026-11-13",
    dueTime: "18:00",
    expiresAt: computeExpiresAt("2026-11-13", "18:00", baseNow),
  };
  const dueEarlierToday: Todo = {
    id: "t-earlier-today",
    text: "Morning standup",
    completed: false,
    createdAt: 101,
    dueDate: "2026-11-13",
    dueTime: "09:00",
    expiresAt: computeExpiresAt("2026-11-13", "09:00", baseNow),
  };
  const completedToday: Todo = {
    id: "t-done-today",
    text: "Send status email",
    completed: true,
    createdAt: 102,
    completedAt: baseNow.getTime(),
    dueDate: "2026-11-13",
    dueTime: "12:00",
    expiresAt: computeExpiresAt("2026-11-13", "12:00", baseNow),
  };
  const dueYesterday: Todo = {
    id: "t-yesterday",
    text: "Overdue invoice",
    completed: false,
    createdAt: 103,
    dueDate: "2026-11-12",
    dueTime: "17:00",
    expiresAt: computeExpiresAt("2026-11-12", "17:00", baseNow),
  };
  const dueTomorrow: Todo = {
    id: "t-tomorrow",
    text: "Prepare demo deck",
    completed: false,
    createdAt: 104,
    dueDate: "2026-11-14",
    dueTime: "10:00",
    expiresAt: computeExpiresAt("2026-11-14", "10:00", baseNow),
  };
  const legacyExpiresToday: Todo = {
    id: "t-legacy-today",
    text: "Legacy task expiring today",
    completed: false,
    createdAt: 105,
    expiresAt: computeExpiresAt("2026-11-13", "21:00", baseNow),
  };

  assert.equal(isTodoDueToday(dueLaterToday, baseNow), true);
  assert.equal(isTodoDueToday(dueEarlierToday, baseNow), true);
  assert.equal(isTodoDueToday(completedToday, baseNow), true);
  assert.equal(isTodoDueToday(legacyExpiresToday, baseNow), true);
  assert.equal(isTodoDueToday(dueYesterday, baseNow), false);
  assert.equal(isTodoDueToday(dueTomorrow, baseNow), false);

  const allTodos = [
    dueLaterToday,
    dueEarlierToday,
    completedToday,
    dueYesterday,
    dueTomorrow,
    legacyExpiresToday,
  ];
  assert.deepEqual(
    filterTodos(allTodos, "today", baseNow).map((t) => t.id),
    ["t-later-today", "t-earlier-today", "t-done-today", "t-legacy-today"],
  );
  assert.equal(filterTodos(allTodos, "all", baseNow).length, 6);
  assert.equal(filterTodos(allTodos, "pending", baseNow).length, 5);
  assert.deepEqual(
    filterTodos(allTodos, "completed", baseNow).map((t) => t.id),
    ["t-done-today"],
  );
});

test("findDuplicateTodo and applyTodoActions prevent duplicate and near-duplicate checklist items", () => {
  const baseNow = new Date("2026-11-13T10:00:00");
  const todayStr = formatLocalDate(baseNow);
  const yesterdayStr = "2026-11-12";

  const existingTodos: Todo[] = [
    {
      id: "todo_faa",
      text: "Complete FAA drone certification",
      completed: false,
      createdAt: 100,
      dueDate: todayStr,
      dueTime: "18:00",
    },
    {
      id: "todo_q1",
      text: "Prepare Q1 financial report",
      completed: false,
      createdAt: 200,
      dueDate: todayStr,
      dueTime: "17:00",
    },
    {
      id: "todo_done_today",
      text: "Send weekly update email",
      completed: true,
      createdAt: 300,
      completedAt: baseNow.getTime(),
      dueDate: todayStr,
      dueTime: "12:00",
    },
    {
      id: "todo_done_yesterday",
      text: "Do 30 min workout",
      completed: true,
      createdAt: 400,
      completedAt: new Date("2026-11-12T08:00:00").getTime(),
      dueDate: yesterdayStr,
      dueTime: "23:59",
    },
  ];

  assert.equal(normalizeTodoText("  - \"Ship MVP v1!\"  "), "ship mvp v1");

  // Duplicates that must be blocked
  const duplicateCandidates: { text: string; id?: string; dueDate?: string }[] = [
    { text: "Complete FAA drone certification" },
    { text: "  complete faa drone certification.  " },
    { text: "- Complete the FAA drone certification!" },
    { text: "Finish FAA drone certification" },
    { text: "Complete FAA drone certification exam" },
    { text: "Prepare Q1 financial reports" },
    { text: "Something completely different", id: "todo_faa" },
    { text: "Send weekly update email", dueDate: todayStr },
    { text: "send weekly update email." },
  ];

  for (const candidate of duplicateCandidates) {
    const res = applyTodoActions(
      existingTodos,
      [{ action: "add", ...candidate }],
      { id: "elon-musk", name: "Elon Musk" },
      "chat-1",
      baseNow,
    );
    assert.equal(
      res.nextTodos.length,
      existingTodos.length,
      `Expected duplicate candidate to be skipped: ${JSON.stringify(candidate)}`,
    );
    assert.equal(res.applied.length, 0);
  }

  // Same batch duplicates must only be added once
  const batchRes = applyTodoActions(
    [],
    [
      { action: "add", text: "Deploy staging server" },
      { action: "add", text: "deploy the staging server!" },
      { action: "add", text: "Deploy staging servers" },
    ],
    { id: "elon-musk", name: "Elon Musk" },
    "chat-1",
    baseNow,
  );
  assert.equal(batchRes.nextTodos.length, 1);
  assert.equal(batchRes.applied.length, 1);

  // Legitimately distinct tasks (and recurring completed-yesterday task) must be allowed
  const allowedCandidates: { text: string; dueDate?: string }[] = [
    { text: "Prepare Q2 financial report" },
    { text: "Ship MVP v1" },
    { text: "Ship MVP v2" },
    { text: "Write backend unit tests" },
    { text: "Write frontend unit tests" },
    { text: "Do 30 min workout", dueDate: todayStr },
  ];

  let rolling = [...existingTodos];
  for (const candidate of allowedCandidates) {
    const prevLen = rolling.length;
    const res = applyTodoActions(
      rolling,
      [{ action: "add", ...candidate }],
      { id: "elon-musk", name: "Elon Musk" },
      "chat-1",
      baseNow,
    );
    assert.equal(
      res.nextTodos.length,
      prevLen + 1,
      `Expected distinct task to be allowed: ${JSON.stringify(candidate)}`,
    );
    assert.equal(res.applied.length, 1);
    rolling = res.nextTodos;
  }

  assert.ok(findDuplicateTodo(existingTodos, "Finish the FAA drone certification"));
  assert.equal(findDuplicateTodo(existingTodos, "Prepare Q2 financial report"), undefined);
});

test("buildContext rechecks all trailing consecutive user messages and preserves their attachments", () => {
  const elonBot = initialWorkspace.bots.find((b) => b.id === "elon-musk") || initialWorkspace.bots[0];
  const docs: RagDocument[] = [
    {
      id: "doc_policy",
      name: "company_policy.md",
      content: "Remote employees receive a $500 monthly wellness stipend.",
      size: 60,
      uploadedAt: 1000,
      enabled: true,
    },
  ];
  const multiMsgChat: Chat = {
    id: "chat_multi",
    botId: elonBot.id,
    title: "Policy question",
    summary: "",
    compactedCount: 0,
    updatedAt: Date.now(),
    messages: [
      { id: "m1", role: "user", content: "What does company_policy.md say about the wellness stipend?", attachments: [{ id: "a1", name: "receipt.png", type: "image/png", size: 100, url: "data:image/png;base64,AAAA" }] },
      { id: "m2", role: "user", content: "Also tell me how to claim it" },
      { id: "m3", role: "user", content: "Be brief" },
    ],
  };

  const { messages, ragSources } = buildContext(multiMsgChat, elonBot, [], new Date(), [], docs);
  const sys = messages[0].content as string;

  // Should instruct bot to recheck all unanswered consecutive messages
  assert.ok(sys.includes("multiple consecutive messages"));
  // Should instruct checklist bots never to add duplicates
  assert.ok(sys.includes("NEVER add duplicate items to the checklist"));
  // Should retrieve RAG docs matching the FIRST unanswered message, not just "Be brief"
  assert.ok(ragSources.some((r) => r.docName === "company_policy.md"));
  // Should keep attachment on m1 even though it is 3 messages from the end
  assert.ok(Array.isArray(messages[1].content));
  assert.ok((messages[1].content as any[]).some((p) => p.type === "image_url"));

  // Single user message should NOT add the multi-message note
  const singleChat: Chat = {
    ...multiMsgChat,
    messages: [{ id: "m1", role: "user", content: "Hello" }],
  };
  const { messages: singleMessages } = buildContext(singleChat, elonBot, [], new Date(), [], docs);
  assert.ok(!(singleMessages[0].content as string).includes("multiple consecutive messages"));
});

test("parseTodoActions handles LLM formatting variants, aliases, apostrophes, and unclosed tags", () => {
  // Aliases and ID variants
  const aliases = parseTodoActions(
    `<todo_action action="remove" todo_id="t1" />
<todo-action action="drop" taskId="t2" />
<todo_action action="done" item_id="t3" />
<todo_action action="edit" task_id="t4" title="New title" />`,
  );
  assert.deepEqual(
    aliases.actions.map((a) => [a.action, a.id, a.text]),
    [
      ["delete", "t1", undefined],
      ["delete", "t2", undefined],
      ["complete", "t3", undefined],
      ["update", "t4", "New title"],
    ],
  );
  assert.equal(aliases.cleaned, "");

  // Unquoted, whitespace around =, and smart quotes
  const messy = parseTodoActions(
    `Removed one.
<todo_action action=delete id=todo_1 />
<todo_action action = “remove” id = “todo_2” />`,
  );
  assert.deepEqual(
    messy.actions.map((a) => [a.action, a.id]),
    [
      ["delete", "todo_1"],
      ["delete", "todo_2"],
    ],
  );
  assert.equal(messy.cleaned, "Removed one.");

  // Apostrophe and > inside double-quoted text
  const specialChars = parseTodoActions(
    `Done. <todo_action action="delete" text="Don't skip A > B" />`,
  );
  assert.equal(specialChars.actions.length, 1);
  assert.equal(specialChars.actions[0].text, "Don't skip A > B");
  assert.equal(specialChars.cleaned, "Done.");

  // Unclosed tag followed by prose and then a paired tag preserves prose
  const unclosedAndPaired = parseTodoActions(
    `<todo_action action="delete" id="t1">
Two items left.
<todo_action action="complete" id="t2"></todo_action>`,
  );
  assert.deepEqual(
    unclosedAndPaired.actions.map((a) => [a.action, a.id]),
    [
      ["delete", "t1"],
      ["complete", "t2"],
    ],
  );
  assert.equal(unclosedAndPaired.cleaned, "Two items left.");

  // Fenced code block with hyphenated name and quoted key-value syntax
  const kvBlock = parseTodoActions(
    `\`\`\`todo-action
action: "remove", id: "todo_99",
\`\`\``,
  );
  assert.equal(kvBlock.actions.length, 1);
  assert.equal(kvBlock.actions[0].action, "delete");
  assert.equal(kvBlock.actions[0].id, "todo_99");
  assert.equal(kvBlock.cleaned, "");
});

test("applyTodoActions matches deleted tasks robustly and reports unmatched mutations", () => {
  const todos: Todo[] = [
    {
      id: "todo_60",
      text: "60-min block: 1 problem coded from scratch on a timer, no peeking — or Hello Interview SD Module 1 + 1-page summary from memory",
      completed: false,
      createdAt: 100,
    },
    {
      id: "todo_scrum",
      text: "Scrum slice: list every item due at Tue 12:00 standup, write the truthful update, finish only that slice",
      completed: false,
      createdAt: 200,
    },
    {
      id: "todo_90",
      text: "90-min deliberate practice 9:00–10:30: 2 problems coded from scratch on a timer, no peeking — or Hello Interview SD Module 1 + 1-page summary from memory",
      completed: false,
      createdAt: 300,
    },
  ];

  // Quoted / prefixed / case-mismatched ID still deletes the right item
  const byMessyId = applyTodoActions(todos, [{ action: "delete", id: 'id: "TODO_90"' }]);
  assert.equal(byMessyId.nextTodos.length, 2);
  assert.equal(byMessyId.applied.length, 1);
  assert.equal(byMessyId.applied[0].id, "todo_90");
  assert.equal(byMessyId.unmatched.length, 0);

  // ASCII hyphen '-' matches en-dash '–' and em-dash '—'
  const byAsciiDashes = applyTodoActions(todos, [
    {
      action: "delete",
      text: "90-min deliberate practice 9:00-10:30: 2 problems coded from scratch on a timer, no peeking - or Hello Interview SD Module 1 + 1-page summary from memory",
    },
  ]);
  assert.equal(byAsciiDashes.nextTodos.length, 2);
  assert.equal(byAsciiDashes.applied[0].id, "todo_90");

  // Token-overlap snippet matches 90-min task and leaves 60-min task intact
  const bySnippet = applyTodoActions(todos, [
    { action: "delete", text: "90-min deliberate practice" },
  ]);
  assert.equal(bySnippet.nextTodos.length, 2);
  assert.equal(bySnippet.applied[0].id, "todo_90");
  assert.ok(bySnippet.nextTodos.some((t) => t.id === "todo_60"));

  // Numeric guard prevents wrong deletion
  const wrongNumber = applyTodoActions(todos, [
    { action: "delete", text: "45-min deliberate practice" },
  ]);
  assert.equal(wrongNumber.nextTodos.length, 3);
  assert.equal(wrongNumber.applied.length, 0);
  assert.equal(wrongNumber.unmatched.length, 1);
  assert.equal(wrongNumber.unmatched[0].action, "delete");

  // Non-existent ID reports unmatched without silently lying
  const missingId = applyTodoActions(todos, [{ action: "delete", id: "does_not_exist" }]);
  assert.equal(missingId.nextTodos.length, 3);
  assert.equal(missingId.applied.length, 0);
  assert.equal(missingId.unmatched.length, 1);

  // Duplicate add skip is NOT reported as unmatched
  const dupAdd = applyTodoActions(todos, [{ action: "add", text: todos[1].text }]);
  assert.equal(dupAdd.nextTodos.length, 3);
  assert.equal(dupAdd.applied.length, 0);
  assert.equal(dupAdd.unmatched.length, 0);
});

test("buildContext preserves prior todoActions trace and enforces tag-based execution rule", () => {
  const elonBot = initialWorkspace.bots.find((b) => b.id === "elon-musk")!;
  const oshoBot = CURATED_BOTS.find((b) => b.id === "osho")!;
  const historyChat: Chat = {
    id: "chat_todo_trace",
    botId: elonBot.id,
    title: "Checklist cleanup",
    summary: "",
    compactedCount: 0,
    updatedAt: Date.now(),
    messages: [
      { id: "u1", role: "user", content: "Add a practice task" },
      {
        id: "a1",
        role: "assistant",
        content: "Added your task.",
        todoActions: [{ action: "add", id: "todo_90", text: "90-min deliberate practice", dueDate: "2026-12-28", dueTime: "23:00" }],
      },
      { id: "u2", role: "user", content: "Delete the duplicate" },
    ],
  };

  const { messages } = buildContext(historyChat, elonBot, [], new Date(), []);
  const sys = messages[0].content as string;
  assert.ok(sys.includes("CRITICAL EXECUTION RULE"));
  assert.ok(sys.includes("does NOT modify the checklist"));
  assert.ok(
    (messages[2].content as string).includes('<todo_action action="add" id="todo_90" text="90-min deliberate practice" dueDate="2026-12-28" dueTime="23:00" />'),
  );

  // Non-checklist bot should NOT get todo action traces
  const { messages: oshoMessages } = buildContext(historyChat, oshoBot, [], new Date(), []);
  assert.ok(!(oshoMessages[2].content as string).includes("<todo_action"));
});

