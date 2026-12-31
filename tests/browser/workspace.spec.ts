import { test, expect, type Page } from "@playwright/test";
import { decryptPayload, getChatEncryptionKey, isEncryptedPayload } from "../../src/lib/crypto";

async function getChatPayload(route: any) {
  const json = route.request().postDataJSON();
  if (isEncryptedPayload(json)) {
    return await decryptPayload(json, getChatEncryptionKey("guest"));
  }
  return json;
}
test.beforeEach(async ({ page }) => {
  await page.route("**/api/connection", route => route.fulfill({ json: { connected: true } }));
  await page.route("**/api/models", route => route.fulfill({ json: { models: [
    { id: "openai/gpt-4o-mini", name: "OpenAI: GPT-4o mini", context: 128000, inputPrice: 0.15, outputPrice: 0.6 },
    { id: "anthropic/test-chat", name: "Anthropic: Test Chat", context: 200000, inputPrice: 3, outputPrice: 15 },
    { id: "google/test-free", name: "Google: Test Free", context: 32000, inputPrice: 0, outputPrice: 0 },
  ] } }));
});
async function connect(page: Page) {
  await page.getByRole("button", { name: "Connect API key" }).click();
  await page
    .getByLabel("OpenRouter API key", { exact: true })
    .fill("test-key-never-sent-to-provider");
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect(page.getByRole("button", { name: "API key connected" })).toBeVisible();
}
const sse =
  'data: {"choices":[{"delta":{"content":"Neural networks learn patterns. "}}]}\n\ndata: {"choices":[{"delta":{"content":"**Start with a small experiment.**"}}]}\n\ndata: [DONE]\n\n';
test("model selection is searchable, persists per bot and reaches chat API", async ({ page }) => {
  let sentModel = "";
  await page.route("**/api/chat", async route => {
    const body = await getChatPayload(route);
    sentModel = body?.model;
    return route.fulfill({ contentType: "text/event-stream", body: sse });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Choose model:" }).click();
  await page.getByLabel("Search models").fill("anthropic");
  await expect(page.locator(".model-option")).toHaveCount(1);
  await page.getByRole("button", { name: /Anthropic: Test Chat/ }).click();
  await connect(page);
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("Test model selection");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.locator(".message.assistant")).toContainText("Start with a small experiment.");
  expect(sentModel).toBe("anthropic/test-chat");
  await page.getByRole("button", { name: "⌘ Cipher", exact: true }).click();
  await expect(page.getByRole("button", { name: "Choose model: openai/gpt-4o-mini", exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: "Choose model: anthropic/test-chat", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Configure bot", exact: true }).click();
  await page.getByRole("button", { name: "Choose from model catalog" }).click();
  await page.getByLabel("Search models").fill("google");
  await page.getByRole("button", { name: /Google: Test Free/ }).click();
  await expect(page.getByLabel("OpenRouter model ID")).toHaveValue("google/test-free");
  await page.getByLabel("Name", { exact: true }).fill("Elon Musk edited");
  await page.getByRole("button", { name: "blue color" }).click();
  await page.getByRole("button", { name: "Save bot" }).click();
  await expect(page.getByRole("button", { name: "Choose model: google/test-free", exact: true })).toBeVisible();
  await expect(page.locator(".bot-nav.selected")).toContainText("Elon Musk edited");
});

test("seeded bots can be deleted and stay deleted", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "My bots", exact: true }).click();
  await page.getByRole("button", { name: "Edit Elon Musk", exact: true }).click();

  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Delete bot", exact: true }).click();

  await expect(page.getByRole("heading", { name: "Elon Musk", exact: true })).toHaveCount(0);
  await expect(page.locator(".bot-nav")).toHaveCount(2);
  await page.reload();
  await page.getByRole("button", { name: "My bots", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Elon Musk", exact: true })).toHaveCount(0);
});

test("my bots search filters bots by query and shows empty state when no match", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "My bots", exact: true }).click();
  const searchInput = page.getByLabel("Search bots");
  await expect(searchInput).toBeVisible();

  // Search by name
  await searchInput.fill("Steve");
  await expect(page.getByRole("heading", { name: "Steve Jobs", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Jeff Bezos", exact: true })).toHaveCount(0);

  // Clear search
  await page.getByRole("button", { name: "Clear search" }).click();
  await expect(searchInput).toHaveValue("");
  await expect(page.getByRole("heading", { name: "Steve Jobs", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Jeff Bezos", exact: true })).toBeVisible();

  // No match
  await searchInput.fill("nonexistentquery12345");
  await expect(page.getByText("No matching bots found.")).toBeVisible();
});

test("catalog recovers from failure, empty search works, and key verification is truthful", async ({ page }) => {
  let failure = true;
  await page.route("**/api/models", async route => failure
    ? route.fulfill({ status: 502, json: { error: "Catalog temporarily unavailable" } })
    : route.fallback());
  await page.route("**/api/connection", route => route.fulfill({ status: 401, json: { error: "OpenRouter rejected this API key." } }));
  await page.goto("/");
  await page.getByRole("button", { name: "Choose model:" }).click();
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText("temporarily unavailable");
  failure = false;
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(page.locator(".model-option")).toHaveCount(3);
  await page.getByLabel("Search models").fill("does-not-exist");
  await expect(page.getByText("No models match your search.")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Connect API key" }).click();
  await page.getByLabel("OpenRouter API key", { exact: true }).fill("test-invalid-key");
  await expect(page.getByRole("status")).toContainText("rejected");
  await expect(page.getByRole("button", { name: "API key connected", exact: true })).toHaveCount(0);
  await page.route("**/api/connection", route => route.fulfill({ json: { connected: true } }));
  await page.getByRole("button", { name: "Retry verification" }).click();
  await expect(page.getByRole("status")).toContainText("Key verified");
  await page.getByLabel("OpenRouter API key", { exact: true }).fill("");
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect(page.getByRole("button", { name: "Connect API key" })).toBeVisible();
});

test("wiki search, source navigation, deletion and backup download work", async ({ page }) => {
  await page.route("**/api/chat", route => route.fulfill({ contentType: "text/event-stream", body: sse }));
  await page.goto("/");
  await connect(page);
  await page.getByRole("button", { name: /First principles/ }).click();
  await expect(page.getByRole("textbox", { name: "Message", exact: true })).toHaveValue(/Help me analyze a difficult problem from first principles/);
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("Neural network notes");
  await page.keyboard.press("Enter");
  await expect(page.locator(".message.assistant")).toContainText("Start with a small experiment.");
  await page.getByRole("button", { name: "Open knowledge wiki", exact: true }).click();
  await page.getByPlaceholder("Search your knowledge…").fill("absent-term");
  await expect(page.getByText("No matching notes yet.")).toBeVisible();
  await page.getByPlaceholder("Search your knowledge…").fill("Neural");
  await page.locator(".entry-card").click();
  await page.getByRole("button", { name: "Open source conversation" }).click();
  await expect(page.locator(".message.user")).toContainText("Neural network notes");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export workspace backup" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("myadvisor-workspace.json");
  const path = await download.path();
  const { readFile } = await import("node:fs/promises");
  const text = await readFile(path!, "utf8");
  expect(JSON.parse(text).entries).toHaveLength(1);
  expect(text).not.toContain("test-key-never-sent");
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page.getByRole("button", { name: "Knowledge wiki 1", exact: true }).click();
  await page.locator(".entry-card").click();
  await page.getByRole("button", { name: "Delete wiki entry" }).click();
  await expect(page.getByRole("button", { name: "Knowledge wiki 0", exact: true })).toBeVisible();
});

test("stop generation unlocks composer and navigation", async ({ page }) => {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/chat", async route => {
    await pending;
    await route.fulfill({ contentType: "text/event-stream", body: sse }).catch(() => {});
  });
  await page.goto("/");
  await connect(page);
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("Wait for a response");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByRole("button", { name: "Choose model:" })).toBeDisabled();
  await page.getByRole("button", { name: "Stop generation" }).click();
  await expect(page.locator(".error-banner")).toContainText("Generation stopped");
  release();
  await expect(page.getByRole("button", { name: "Choose model:" })).toBeEnabled();
  await page.getByRole("button", { name: "Start new chat" }).click();
  await expect(page.locator(".message.user")).toHaveCount(0);
});

test("workspace pages scroll at desktop zoom and chat history starts fresh", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 500 });
  await page.goto("/");

  await page.getByRole("button", { name: "My bots", exact: true }).click();
  const library = page.locator(".library");
  await expect(library).toBeVisible();
  expect(await library.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);
  await library.evaluate((element) => element.scrollTo(0, element.scrollHeight));
  expect(await library.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);

  await page.getByRole("button", { name: "Start a conversation", exact: true }).first().click();
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("Unsaved draft");
  await page.getByRole("button", { name: "Chat history", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Message", exact: true })).toHaveValue("");
  await expect(page.locator(".welcome")).toBeVisible();
  expect(await page.locator(".welcome").evaluate((element) => element.scrollTop)).toBe(0);
  const firstWelcomeElement = await page.locator(".orb-wrap").boundingBox();
  const welcomeBox = await page.locator(".welcome").boundingBox();
  expect(firstWelcomeElement!.y).toBeGreaterThanOrEqual(welcomeBox!.y);
});

test("model picker stays within a narrow mobile viewport", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto("/");
  await page.getByRole("button", { name: "Choose model:" }).click();
  await expect(page.getByLabel("Search models")).toBeVisible();
  await page.getByLabel("Search models").fill("google");
  await expect(page.locator(".model-option")).toHaveCount(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: "artifacts/model-picker-mobile.png" });
});
test("status command reports context above the composer without calling chat API", async ({ page }) => {
  let chatCalls = 0;
  await page.route("**/api/chat", route => {
    chatCalls++;
    return route.fulfill({ contentType: "text/event-stream", body: sse });
  });
  await page.goto("/");
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("/status");
  await page.keyboard.press("Enter");
  const status = page.getByRole("status", { name: "Context window status" });
  await expect(status).toBeVisible();
  await expect(status).toContainText("0 tokens used");
  await expect(status).toContainText("128,000 left of 128,000");
  await expect(page.getByRole("textbox", { name: "Message", exact: true })).toHaveValue("");
  expect(chatCalls).toBe(0);
  await expect(page.locator(".knowledge-panel")).toHaveCount(0);
});
test("create bot, stream chat, persist wiki and retrieve it in a new conversation", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  let requestBody:
    { messages: { role: string; content: string }[] } | undefined;
  await page.route("**/api/chat", async (route) => {
    requestBody = await getChatPayload(route);
    await route.fulfill({ contentType: "text/event-stream", body: sse });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Create bot", exact: true }).click();
  await page.getByLabel("Name", { exact: true }).fill("Atlas");
  await page.getByLabel("Short description").fill("A research companion.");
  await page
    .getByLabel("Personality & instructions")
    .fill("Be precise and curious.");
  await page.getByRole("button", { name: "Save bot" }).click();
  await page.getByRole("button", { name: "✳ Atlas", exact: true }).click();
  await connect(page);
  await page
    .getByRole("textbox", { name: "Message", exact: true })
    .fill("Explain neural networks");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.locator(".message.assistant")).toContainText(
    "Start with a small experiment.",
  );
  await expect(
    page.getByRole("button", { name: "Knowledge wiki 1" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Knowledge wiki 1" }).click();
  await page.locator(".entry-card").click();
  await expect(page.getByRole("dialog")).toContainText(
    "Neural networks learn patterns.",
  );
  await page.getByRole("button", { name: "Close wiki entry" }).click();
  await page.getByRole("button", { name: "Start new chat" }).click();
  await page
    .getByRole("textbox", { name: "Message", exact: true })
    .fill("What else about neural networks?");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.locator(".source-chips")).toContainText(
    "Explain neural networks",
  );
  expect(requestBody?.messages[0].content).toContain("RETRIEVED WIKI NOTES");
  await page.reload();
  await expect(
    page.getByRole("button", { name: "✳ Atlas", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Connect API key" }),
  ).toBeVisible();
  expect(
    await page.evaluate(() => localStorage.getItem("myadvisor.workspace.v1.guest")),
  ).not.toContain("test-key-never-sent");
  expect(errors).toEqual([]);
});
test("long conversation compacts before streaming and saves summary", async ({
  page,
}) => {
  await page.goto("/");
  await page.waitForFunction(() => localStorage.getItem('myadvisor.workspace.v1.guest'));
  await page.addInitScript(() => {
    const data = JSON.parse(localStorage.getItem("myadvisor.workspace.v1.guest")!);
    data.chats = [
      {
        id: "long",
        botId: "elon-musk",
        title: "Long memory test",
        summary: "",
        compactedCount: 0,
        updatedAt: 1,
        messages: Array.from({ length: 10 }, (_, i) => ({
          id: String(i),
          role: i % 2 ? "assistant" : "user",
          content: "memory ".repeat(420),
        })),
      },
    ];
    localStorage.setItem("myadvisor.workspace.v1.guest", JSON.stringify(data));
  });
  await page.reload();
  const calls: boolean[] = [];
  await page.route("**/api/chat", async (route) => {
    const body = await getChatPayload(route);
    calls.push(body?.stream);
    await route.fulfill(
      body?.stream
        ? { contentType: "text/event-stream", body: sse }
        : {
            contentType: "application/json",
            body: JSON.stringify({
              choices: [
                {
                  message: { content: "The user prefers practical examples." },
                },
              ],
            }),
          },
    );
  });
  await connect(page);
  await page.getByRole("button", { name: "Long memory test" }).click();
  await page
    .getByRole("textbox", { name: "Message", exact: true })
    .fill("Continue");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.locator(".message.assistant").last()).toContainText(
    "Start with a small experiment.",
  );
  expect(calls).toEqual([false, true]);
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("/status");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("status", { name: "Context window status" })).toContainText(
    "messages compacted into memory",
  );
});
test("missing key and provider errors remain actionable; mobile has no horizontal overflow", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page
    .getByRole("textbox", { name: "Message", exact: true })
    .fill("Hello");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.locator('.error-banner')).toContainText(
    "Add your OpenRouter key",
  );
  await page
    .getByLabel("OpenRouter API key", { exact: true })
    .fill("test-key-not-real");
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page.route("**/api/chat", (route) =>
    route.fulfill({
      status: 402,
      contentType: "application/json",
      body: JSON.stringify({ error: "Your OpenRouter account needs credits." }),
    }),
  );
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.locator('.error-banner')).toContainText("needs credits");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
});

test("checklist Today tab shows only tasks due today", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Open checklist", exact: true }).click();
  const checklist = page.getByRole("complementary", { name: "Checklist" });
  await expect(checklist).toBeVisible();

  const todayStr = await page.evaluate(() => {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  });
  const tomorrowStr = await page.evaluate(() => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  });

  const taskInput = checklist.getByPlaceholder("Add a task...");
  const dateInput = checklist.locator(".checklist-date-input");

  await dateInput.fill(todayStr);
  await taskInput.fill("Due today task");
  await checklist.getByRole("button", { name: "Add task", exact: true }).click();

  await dateInput.fill(tomorrowStr);
  await taskInput.fill("Due tomorrow task");
  await checklist.getByRole("button", { name: "Add task", exact: true }).click();

  await expect(checklist.getByRole("tab", { name: "All (2)" })).toBeVisible();
  await expect(checklist.getByRole("tab", { name: "Today (1)" })).toBeVisible();
  await expect(checklist.locator(".checklist-item")).toHaveCount(2);

  await checklist.getByRole("tab", { name: "Today (1)" }).click();
  await expect(checklist.locator(".checklist-item")).toHaveCount(1);
  await expect(checklist.locator(".checklist-item")).toContainText("Due today task");
  await expect(checklist).not.toContainText("Due tomorrow task");

  // Completing the task in Today keeps it visible as completed with count unchanged
  await checklist.getByRole("button", { name: 'Mark "Due today task" complete' }).click();
  await expect(checklist.locator(".checklist-item.completed")).toContainText("Due today task");
  await expect(checklist.getByRole("tab", { name: "Done (1)" })).toBeVisible();
});

async function navbarBoxes(page: Page) {
  return page.evaluate(() => {
    const rect = (sel: string) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    };
    return {
      icon: rect(".checklist-toggle-btn svg"),
      label: rect(".checklist-toggle-label"),
      badge: rect(".checklist-badge"),
      checklist: rect(".checklist-toggle-btn"),
      theme: rect(".chat-top-header .theme-toggle"),
      expand: rect(".sidebar-expand-btn, .sidebar-toggle-btn"),
    };
  });
}

function boxesOverlap(
  a: { x: number; y: number; width: number; height: number } | null,
  b: { x: number; y: number; width: number; height: number } | null,
) {
  if (!a || !b) return false;
  return !(
    a.x + a.width <= b.x ||
    b.x + b.width <= a.x ||
    a.y + a.height <= b.y ||
    b.y + b.height <= a.y
  );
}

test("checklist icon, label, badge, and theme toggle stay separated", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Open checklist", exact: true }).click();
  const checklist = page.getByRole("complementary", { name: "Checklist" });
  await checklist.getByPlaceholder("Add a task...").fill("Navbar spacing task");
  await checklist.getByRole("button", { name: "Add task", exact: true }).click();
  await checklist.getByRole("button", { name: "Close checklist", exact: true }).click();

  await expect(page.locator(".checklist-badge")).toHaveText("1");
  const desktop = await navbarBoxes(page);
  expect(boxesOverlap(desktop.icon, desktop.badge)).toBe(false);
  expect(boxesOverlap(desktop.icon, desktop.label)).toBe(false);
  expect(boxesOverlap(desktop.label, desktop.badge)).toBe(false);
  expect(boxesOverlap(desktop.checklist, desktop.theme)).toBe(false);
  expect(boxesOverlap(desktop.badge, desktop.theme)).toBe(false);
  expect(boxesOverlap(desktop.expand, desktop.checklist)).toBe(false);
  expect(boxesOverlap(desktop.expand, desktop.theme)).toBe(false);

  await page.setViewportSize({ width: 390, height: 844 });
  const mobile = await navbarBoxes(page);
  expect(boxesOverlap(mobile.icon, mobile.badge)).toBe(false);
  expect(boxesOverlap(mobile.icon, mobile.label)).toBe(false);
  expect(boxesOverlap(mobile.label, mobile.badge)).toBe(false);
  expect(boxesOverlap(mobile.checklist, mobile.theme)).toBe(false);
  expect(boxesOverlap(mobile.badge, mobile.theme)).toBe(false);
  expect(boxesOverlap(mobile.expand, mobile.checklist)).toBe(false);
  expect(boxesOverlap(mobile.expand, mobile.theme)).toBe(false);
});

test("sidebar collapse control lines up with the brand mark", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Expand sidebar", exact: true }).click();
  const collapse = page.getByRole("button", { name: "Collapse sidebar", exact: true });
  const brandIcon = page.locator(".brand-mark-icon");
  const brandName = page.locator(".brand-mark-name");
  await expect(collapse).toBeVisible();
  const collapseBox = await collapse.boundingBox();
  const iconBox = await brandIcon.boundingBox();
  const nameBox = await brandName.boundingBox();
  expect(collapseBox && iconBox && nameBox).toBeTruthy();
  const collapseCenter = collapseBox!.y + collapseBox!.height / 2;
  const iconCenter = iconBox!.y + iconBox!.height / 2;
  const nameCenter = nameBox!.y + nameBox!.height / 2;
  expect(Math.abs(collapseCenter - iconCenter)).toBeLessThan(2);
  expect(Math.abs(iconCenter - nameCenter)).toBeLessThan(2);
  expect(iconBox!.x - (collapseBox!.x + collapseBox!.width)).toBeGreaterThan(4);
});

test("app uses the ember theme without the space background", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".space-star-background")).toHaveCount(0);
  await expect(page.locator("canvas")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Toggle theme" }).first()).toBeVisible();
  const iconHref = await page.locator('link[rel="icon"]').first().getAttribute("href");
  expect(iconHref || "").toContain("icon");
  const canvas = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  expect(["rgb(13, 11, 10)", "rgb(243, 238, 230)"]).toContain(canvas);
});
