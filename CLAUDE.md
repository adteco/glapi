# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Repository Overview

This repository contains a monorepo for the GLAPI project, which is a revenue recognition system with an accounting dimensions API. The project is structured using Turborepo and Bun workspaces, with three main applications and several packages:

- **apps/api**: Express.js REST API server with authentication middleware
- **apps/docs**: Documentation site built with Next.js and MDX for API documentation  
- **apps/web**: Web application built with Next.js using Stytch for authentication and shadcn/ui components
- **packages/api-service**: Service layer with business logic for customers, organizations, and accounting dimensions
- **packages/business**: Core business logic and transaction handling
- **packages/database**: Database access layer using Drizzle ORM with PostgreSQL schemas

## Common Commands

### Development

```bash
# Install dependencies with Bun
bun install

# Start development server for all workspaces
bun run dev

# Start development servers for specific workspaces
bun run --cwd apps/web dev
bun run --cwd apps/docs dev
bun run dev:api  # Start the Express API server only
```

### Building

```bash
# Build all workspaces
bun run build

# Build specific workspace
bun run --cwd apps/web build
bun run --cwd apps/docs build
```

### Testing and Linting

```bash
# Run linting on all workspaces
bun run lint

# Run linting on specific workspace
bun run --cwd apps/web lint

# Type checking
bun run type-check

# Type checking specific workspace
bun run --cwd apps/web type-check
```

### Database Operations

```bash
# Generate database schemas from schema files
bun run db:generate

# Run database migrations
bun run db:migrate

# Test database connection
bun run --cwd packages/database test:connection
```

## Architecture

The project follows a monorepo structure using Turborepo for task orchestration and Bun for package management:

1. **API Server (apps/api)**:
   - Express.js REST API with CORS support
   - Route handlers for customers, organizations, classes, departments, locations, subsidiaries
   - Authentication middleware
   - Uses packages/api-service for business logic

2. **Web Application (apps/web)**:
   - Next.js application with App Router
   - Clerk for authentication and user management
   - shadcn/ui components with Radix UI primitives
   - Forms with react-hook-form and zod validation
   - CRUD interfaces for accounting dimensions

3. **Documentation (apps/docs)**:
   - Next.js with MDX for API documentation
   - Tailwind CSS for styling
   - API endpoint documentation for all accounting dimensions

4. **API Service Layer (packages/api-service)**:
   - Service classes for each accounting dimension (customers, organizations, etc.)
   - Type definitions for all entities
   - Stytch utilities for authentication
   - Base service pattern for common CRUD operations

5. **Database Layer (packages/database)**:
   - Drizzle ORM with PostgreSQL
   - Repository pattern for data access
   - Schema definitions for accounting dimensions and revenue recognition entities
   - Migration scripts and database connection utilities

The system is designed around accounting dimensions (customers, organizations, subsidiaries, departments, locations, classes) with a focus on revenue recognition, contract management, and performance obligation tracking. The API follows RESTful conventions with consistent patterns across all dimension endpoints.

## Development Notes

- The project uses TypeScript throughout for type safety
- Zod is used for runtime validation across API and web layers
- The API server uses Express.js with middleware for authentication and CORS
- Repository and service patterns provide consistent data access and business logic
- All accounting dimensions follow the same CRUD pattern for consistency
- Tests can be run on individual packages with `bun run --cwd <package-dir> test` (never `bun test`, which starts Bun's own test runner instead of Vitest)

## Bun Notes

Bun is the package manager and script runner. Node.js is still the runtime: apps, tests and build tools execute on Node.

- Use `bun run <script>` for package scripts. `bun test` and `bun build` are Bun's own test runner and bundler, not this repo's `test` and `build` scripts.
- Run a script in one workspace with `bun run --cwd <package-dir> <script>`, for example `bun run --cwd packages/database test`.
- Use `bunx <tool>` for installed binaries such as `turbo` and `playwright`.
- `bun.lock` is the only lockfile. CI and Docker install with `bun install --frozen-lockfile`.
- `trustedDependencies` in the root `package.json` is deliberately empty, so no dependency install script runs. Add a package there only if it genuinely needs its install script.
- `bunfig.toml` sets the isolated linker: a workspace can only import packages listed in its own `package.json`.

## Important: Monorepo Import Guidelines

- **DO NOT use relative paths between packages** - This is a monorepo managed by Bun workspaces
- Always import packages using their package names as defined in their package.json
- Example: Use `import { something } from '@glapi/database'` NOT `import { something } from '../database'`
- Each package should be treated as an independent module with its own dependencies
- The monorepo tooling (Bun and Turborepo) handles the linking between packages automatically

## AI Tool Development

The project includes an OpenAPI-driven AI assistant that can execute tRPC procedures. AI tools are auto-generated from OpenAPI specs with `x-ai-*` extensions.

### Quick Start: Adding AI to a Procedure

```typescript
import { createReadOnlyAIMeta } from '../ai-meta';

export const customersRouter = router({
  list: authenticatedProcedure
    .meta({
      ai: createReadOnlyAIMeta(
        'list_customers',
        'Search and retrieve customer records'
      ),
    })
    .input(listCustomersSchema)
    .query(async ({ input, ctx }) => {
      // Implementation
    }),
});
```

### AI Tool Generation Commands

```bash
# Generate AI tools from OpenAPI spec
bun run --cwd packages/trpc generate:ai-tools

# Generate both OpenAPI spec and AI tools
bun run --cwd packages/trpc generate:api
```

### Key Files

| File | Purpose |
|------|---------|
| `packages/trpc/src/ai-meta.ts` | AI metadata types and helper functions |
| `packages/api-service/src/ai/openapi-extensions.ts` | x-ai-* extension Zod schemas |
| `packages/trpc/src/openapi-generator.ts` | OpenAPI generator with AI extensions |
| `apps/web/src/lib/ai/generated/` | Auto-generated tools (DO NOT EDIT) |
| `docs/ai-openapi-extensions.md` | Full extension reference guide |

### Helper Functions

- `createReadOnlyAIMeta(name, desc)` - For list/get queries (LOW risk)
- `createWriteAIMeta(name, desc)` - For create/update mutations (MEDIUM risk)
- `createDeleteAIMeta(name, desc)` - For delete mutations (HIGH risk)

### Pre-commit Hook

The pre-commit hook auto-regenerates AI tools when router files change. Generated files are committed automatically.

See [docs/ai-openapi-extensions.md](docs/ai-openapi-extensions.md) for comprehensive documentation.

<!-- MCP_AGENT_MAIL_AND_BEADS_SNIPPET_START -->

## MCP Agent Mail: coordination for multi-agent workflows

What it is
- A mail-like layer that lets coding agents coordinate asynchronously via MCP tools and resources.
- Provides identities, inbox/outbox, searchable threads, and advisory file reservations, with human-auditable artifacts in Git.

Why it's useful
- Prevents agents from stepping on each other with explicit file reservations (leases) for files/globs.
- Keeps communication out of your token budget by storing messages in a per-project archive.
- Offers quick reads (`resource://inbox/...`, `resource://thread/...`) and macros that bundle common flows.

How to use effectively
1) Same repository
   - Register an identity: call `ensure_project`, then `register_agent` using this repo's absolute path as `project_key`.
   - Reserve files before you edit: `file_reservation_paths(project_key, agent_name, ["src/**"], ttl_seconds=3600, exclusive=true)` to signal intent and avoid conflict.
   - Communicate with threads: use `send_message(..., thread_id="FEAT-123")`; check inbox with `fetch_inbox` and acknowledge with `acknowledge_message`.
   - Read fast: `resource://inbox/{Agent}?project=<abs-path>&limit=20` or `resource://thread/{id}?project=<abs-path>&include_bodies=true`.
   - Tip: set `AGENT_NAME` in your environment so the pre-commit guard can block commits that conflict with others' active exclusive file reservations.

2) Across different repos in one project (e.g., Next.js frontend + FastAPI backend)
   - Option A (single project bus): register both sides under the same `project_key` (shared key/path). Keep reservation patterns specific (e.g., `frontend/**` vs `backend/**`).
   - Option B (separate projects): each repo has its own `project_key`; use `macro_contact_handshake` or `request_contact`/`respond_contact` to link agents, then message directly. Keep a shared `thread_id` (e.g., ticket key) across repos for clean summaries/audits.

Macros vs granular tools
- Prefer macros when you want speed or are on a smaller model: `macro_start_session`, `macro_prepare_thread`, `macro_file_reservation_cycle`, `macro_contact_handshake`.
- Use granular tools when you need control: `register_agent`, `file_reservation_paths`, `send_message`, `fetch_inbox`, `acknowledge_message`.

Common pitfalls
- "from_agent not registered": always `register_agent` in the correct `project_key` first.
- "FILE_RESERVATION_CONFLICT": adjust patterns, wait for expiry, or use a non-exclusive reservation when appropriate.
- Auth errors: if JWT+JWKS is enabled, include a bearer token with a `kid` that matches server JWKS; static bearer is used only when JWT is disabled.

## Integrating with Beads (dependency-aware task planning)

Beads provides a lightweight, dependency-aware issue database and a CLI (`bd`) for selecting "ready work," setting priorities, and tracking status. It complements MCP Agent Mail's messaging, audit trail, and file-reservation signals. Project: [steveyegge/beads](https://github.com/steveyegge/beads)

Recommended conventions
- **Single source of truth**: Use **Beads** for task status/priority/dependencies; use **Agent Mail** for conversation, decisions, and attachments (audit).
- **Shared identifiers**: Use the Beads issue id (e.g., `bd-123`) as the Mail `thread_id` and prefix message subjects with `[bd-123]`.
- **Reservations**: When starting a `bd-###` task, call `file_reservation_paths(...)` for the affected paths; include the issue id in the `reason` and release on completion.

Typical flow (agents)
1) **Pick ready work** (Beads)
   - `bd ready --json` → choose one item (highest priority, no blockers)
2) **Reserve edit surface** (Mail)
   - `file_reservation_paths(project_key, agent_name, ["src/**"], ttl_seconds=3600, exclusive=true, reason="bd-123")`
3) **Announce start** (Mail)
   - `send_message(..., thread_id="bd-123", subject="[bd-123] Start: <short title>", ack_required=true)`
4) **Work and update**
   - Reply in-thread with progress and attach artifacts/images; keep the discussion in one thread per issue id
5) **Complete and release**
   - `bd close bd-123 --reason "Completed"` (Beads is status authority)
   - `release_file_reservations(project_key, agent_name, paths=["src/**"])`
   - Final Mail reply: `[bd-123] Completed` with summary and links

Mapping cheat-sheet
- **Mail `thread_id`** ↔ `bd-###`
- **Mail subject**: `[bd-###] …`
- **File reservation `reason`**: `bd-###`
- **Commit messages (optional)**: include `bd-###` for traceability

Event mirroring (optional automation)
- On `bd update --status blocked`, send a high-importance Mail message in thread `bd-###` describing the blocker.
- On Mail "ACK overdue" for a critical decision, add a Beads label (e.g., `needs-ack`) or bump priority to surface it in `bd ready`.

Pitfalls to avoid
- Don't create or manage tasks in Mail; treat Beads as the single task queue.
- Always include `bd-###` in message `thread_id` to avoid ID drift across tools.


<!-- MCP_AGENT_MAIL_AND_BEADS_SNIPPET_END -->


<!-- BEGIN BEADS INTEGRATION v:1 profile:minimal hash:ca08a54f -->
## Beads Issue Tracker

This project uses **bd (beads)** for issue tracking. Run `bd prime` to see full workflow context and commands.

### Quick Reference

```bash
bd ready              # Find available work
bd show <id>          # View issue details
bd update <id> --claim  # Claim work
bd close <id>         # Complete work
```

### Rules

- Use `bd` for ALL task tracking — do NOT use TodoWrite, TaskCreate, or markdown TODO lists
- Run `bd prime` for detailed command reference and session close protocol
- Use `bd remember` for persistent knowledge — do NOT use MEMORY.md files

## Session Completion

**When ending a work session**, you MUST complete ALL steps below. Work is NOT complete until `git push` succeeds.

**MANDATORY WORKFLOW:**

1. **File issues for remaining work** - Create issues for anything that needs follow-up
2. **Run quality gates** (if code changed) - Tests, linters, builds
3. **Update issue status** - Close finished work, update in-progress items
4. **PUSH TO REMOTE** - This is MANDATORY:
   ```bash
   git pull --rebase
   bd dolt push
   git push
   git status  # MUST show "up to date with origin"
   ```
5. **Clean up** - Clear stashes, prune remote branches
6. **Verify** - All changes committed AND pushed
7. **Hand off** - Provide context for next session

**CRITICAL RULES:**
- Work is NOT complete until `git push` succeeds
- NEVER stop before pushing - that leaves work stranded locally
- NEVER say "ready to push when you are" - YOU must push
- If push fails, resolve and retry until it succeeds
<!-- END BEADS INTEGRATION -->
