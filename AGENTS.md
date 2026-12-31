<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

Before using ui-sdk, follow the ui-sdk skill if it's installed, and read node_modules/@ui-sdk/react/docs/llms.txt. To build a new component, also search node_modules/@ui-sdk/react/docs/core.md by heading, and read rendering.md next to it.

# Ship completed changes

After finishing requested code or UI changes in this repo:

1. Verify the work (typecheck, tests, and browser checks when the UI changed).
2. Commit the completed changes with a clear message. Do not commit secrets, `.env` files, or unrelated generated noise such as `next-env.d.ts` unless it belongs in the change.
3. Push and merge to `main`. If the work is already on `main`, push `main`. If it is on another branch, merge that branch into `main` and push `main`. Do not force-push. Do not skip git hooks.
4. Watch the Vercel production deployment for the pushed `main` commit until it finishes. Use the Vercel CLI (`npx vercel`), GitHub commit statuses/deployments for `mahadevan24/myadvisor`, or the Vercel dashboard. Production URL: `https://myadvisor-tau.vercel.app`.
5. Tell the user once deployment is completed. Include whether it succeeded or failed, the commit, and the live URL. If it is still building, keep checking and report only when it is done or clearly failed.

