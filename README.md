# Pluck MCP starter and free-preview CLI

Built as an open-source example for a Pluck Taskmarket bounty.

A Claude Code MCP connection starter with a dependency-free Node.js discovery check and URL-to-Markdown/product-information preview CLI for [Pluck](https://plucklive.com). See the official [agent developer hub](https://plucklive.com/agents). The MCP check discovers tool metadata; a separate free HTTP workflow captures original preview responses and explicitly unverified interpretations. No MCP tool is executed.

## Run

Node.js 22 or newer; no npm install, API key, account, wallet, or environment file is needed. This capture and the tests ran on `v25.8.0`; Node 22 itself has not been tested.

```sh
node --test
node src/cli.mjs --url https://plucklive.com/for/skincare --out examples/my-live-capture.json
```

Only send public, non-sensitive URLs that you are allowed to process. Pluck receives the source URL. Existing captures are never overwritten: use a new output filename on each run. The optional `--timeout-ms 15000` controls each request (1–60000 ms). Successful runs print three JSON lines; failures save their HTTP/error evidence and exit nonzero. Incomplete objects are marked `incomplete`, also with a nonzero exit.

## Workflow and spending boundary

1. GET `https://plucklive.com/api/v1/url-markdown?url=...`.
2. If the first request succeeds, GET `https://plucklive.com/api/v1/shopify-extract?url=...`.
3. Save capture time, runtime, source URL, request URLs, HTTP status, complete parsed response objects, and interpretation warnings.

The endpoint origin and two paths are fixed in code. Redirects are refused. Each response is limited to 2 MB and each call has a timeout. Any failure, including HTTP 402, stops the workflow before a subsequent request. There is no retry, payment signing, paid fallback, wallet dependency, authentication header, or `/api/x402/*` call. Authorized spending is zero; this client cannot authorize a payment.

## Real sample, not verified product pricing

[Live JSON](examples/live-2026-12-09.json) was captured at `2026-12-09T09:01:22.041Z` against Pluck's own skincare landing page. [Console output](examples/live-2026-12-09.stdout.txt) contains the three lines from that run. Exact command:

```sh
node src/cli.mjs --url https://plucklive.com/for/skincare --out examples/live-2026-12-09.json
```

The recorded filename already exists, so use a different filename when reproducing it. Live latency and page content can change.

The response reported `priceUsd: 0`, a default variant, and a stock flag. These can be preview defaults, incomplete extraction, or estimates; they are **not evidence of a free product or verified stock**. The sample is a marketing page, not proof of a Shopify product. `calls[].response` preserves provider values; `interpretation.product.price.verifiedValue` and `verifiedStock` stay `null`, including for positive reported prices. Missing fields remain missing/null with warnings. `status: "ok"` means successful JSON requests and the minimum expected field shapes, not commercial fact verification. Markdown is preserved as returned, including literal escape sequences.

## MCP starter: configuration, discovery, and zero-budget workflow

The included [project configuration](.mcp.json) points Claude Code to the official HTTP server:

```json
{"mcpServers":{"pluck":{"type":"http","url":"https://plucklive.com/api/mcp"}}}
```

Use this as a project template in a folder you control; do not overwrite existing client configuration. A Claude Code user can inspect the project server through `/mcp`. Review connection approval and keep tool execution approval enabled. This repository does not modify user-level settings, install a client, authenticate, or enable automatic tool approval. The configuration itself does not enforce the CLI's payment boundary; do not approve MCP tool calls for this zero-budget workflow.

The bounty's exact copy-paste connection command from the official agent guide is also provided (not executed during this example):

```sh
claude mcp add --transport http pluck https://plucklive.com/api/mcp
```

Verify connectivity without invoking a tool:

```sh
node src/mcp-smoke.mjs --out examples/my-mcp-discovery.json
```

The bounded client sends only `initialize` (protocol `2025-03-26`, empty client capabilities), `notifications/initialized`, and `tools/list`. It supports JSON and event-stream responses, limits each response to 2 MB/15 seconds, refuses redirects, and makes no retries. HTTP 402/401/403 or a protocol mismatch stops the sequence. Session headers, if issued, stay in memory and are not written to evidence. There is no `tools/call` interface, wallet, key, login or paid fallback.

Actual command on 2026-12-09:

```sh
node src/mcp-smoke.mjs --out examples/mcp-discovery-2026-12-09.json
```

```jsonl
{"method":"initialize","httpStatus":200,"ok":true}
{"method":"notifications/initialized","httpStatus":202,"ok":true}
{"method":"tools/list","httpStatus":200,"ok":true}
{"status":"ok","toolsListed":16,"toolCalls":0,"paymentAttempts":0}
```

[Discovery evidence](examples/mcp-discovery-2026-12-09.json) contains the actual server identity, schemas, timestamps and HTTP statuses. This verifies protocol connectivity and discovery, not Claude Code's interactive client setup, tool execution, free tool pricing, or task output quality. Use a new filename to reproduce it.

Start with the copyable [free-preview workflow prompt](prompts/free-preview.md): inspect MCP metadata, run the separate free-preview CLI for an authorized public URL, then summarize its JSON with provenance and uncertainty. MCP tools and x402 routes may require payment; the prompt prohibits invoking them. The original real preview JSON above remains the data-producing example. This targets the bounty's MCP starter alternative; it does not claim to implement the preview-plus-x402 script alternative.

Configuration/lifecycle references: [Claude Code MCP](https://code.claude.com/docs/en/mcp), [MCP initialization](https://modelcontextprotocol.io/specification/2025-03-26/basic/lifecycle), [HTTP transport](https://modelcontextprotocol.io/specification/2025-03-26/basic/transports).

## API documentation and limitations

Reviewed on 2026-12-09: [agent guide](https://plucklive.com/agents), [OpenAPI](https://plucklive.com/openapi.json), and [llms.txt](https://plucklive.com/llms.txt). The published API guide focuses on paid x402 routes; these two preview routes are referenced in the [bounty brief](https://api.taskmarket.dev/api/tasks/0x63ed387df106bb8ca4a29d5855c6b4a6f668707af2f94d63b28f9ddb96068ceb?chainId=8453) and were observed returning unauthenticated HTTP 200 today. Their continued availability and completeness are not guaranteed. The client stops if access conditions change.

No distinct published terms page was found in the reviewed links. `/terms` and `/privacy` returned the same application shell as the homepage, not readable policy text. This is a documentation limitation, not a claim that no terms apply or that every usage is permitted.

## Tests and license

`node --test` runs eleven offline tests: six preview tests covering payment/network/timeout failures, incomplete/default prices, invalid/oversized JSON and endpoint/input restrictions; plus five MCP tests covering the exact discovery-only sequence, session evidence hygiene, authentication/payment stops, event-stream framing, timeouts/protocol mismatch and invalid responses. Mocks exercise failure paths without paid requests.

[MIT license](LICENSE) applies to the example code. Provider response content and external pages remain attributable to their sources. No directory entry, social post, paid request, or bounty submission is performed by this CLI.
