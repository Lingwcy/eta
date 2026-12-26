import { Type, type Static } from "typebox";
import type { Models } from "@earendil-works/pi-ai";
import { defineExtension, defineTool } from "@eta/agent";
import { intentParameter, TOOL_INTENT } from "@eta/agent/tools";
import type { ImageProcessor } from "../../../images/types.ts";
import type { WebSearchResultItem, WebSearchToolDetails } from "../../../shared/web-search.ts";
import type { WebSearchEngine } from "../../../service/websearch/index.ts";
import type { WebFetchEngine } from "../../../service/webfetch/index.ts";

const MAX_SEARCH_MARKDOWN_CHARS = 12_000;

const webSearchSchema = Type.Object(
  {
    description: intentParameter,
    query: Type.String({
      description:
        "Search query string (1-500 chars). Include the current year when searching for recent releases, docs, or current events.",
    }),
    maxResults: Type.Optional(
      Type.Number({
        description: "Maximum number of search results to return (1-10, default: 8).",
      }),
    ),
    mode: Type.Optional(
      Type.Union([Type.Literal("auto"), Type.Literal("fast"), Type.Literal("deep")], {
        description: "Search depth mode: 'auto' (default), 'fast', or 'deep'.",
      }),
    ),
    recency: Type.Optional(
      Type.Union(
        [Type.Literal("day"), Type.Literal("week"), Type.Literal("month"), Type.Literal("year")],
        {
          description: "Optional freshness filter for recent sources.",
        },
      ),
    ),
    includeDomains: Type.Optional(
      Type.Array(Type.String(), {
        description: "Optional list of domains to restrict results to (e.g. ['docs.python.org']).",
      }),
    ),
    excludeDomains: Type.Optional(
      Type.Array(Type.String(), {
        description: "Optional list of domains to exclude from results.",
      }),
    ),
  },
  { [TOOL_INTENT]: true },
);

const webFetchSchema = Type.Object(
  {
    description: intentParameter,
    url: Type.String({
      description: "Fully-formed http:// or https:// URL to fetch and read.",
    }),
    format: Type.Optional(
      Type.Union([Type.Literal("markdown"), Type.Literal("text"), Type.Literal("html")], {
        description: "Output format for HTML pages: 'markdown' (default), 'text', or 'html'.",
      }),
    ),
    timeout: Type.Optional(
      Type.Number({
        description: "Optional timeout in seconds (1-120, default: 25).",
      }),
    ),
  },
  { [TOOL_INTENT]: true },
);

export type WebSearchToolInput = Static<typeof webSearchSchema>;
export type WebFetchToolInput = Static<typeof webFetchSchema>;

export function formatWebSearchMarkdown(options: {
  readonly query: string;
  readonly providerName: string;
  readonly cached: boolean;
  readonly results: readonly WebSearchResultItem[];
}): string {
  if (options.results.length === 0) {
    return `No web search results found for "${options.query}" (via ${options.providerName}). Try broadening the query or removing domain/recency filters.`;
  }
  const header = `Found ${options.results.length} result${options.results.length === 1 ? "" : "s"} via ${options.providerName}${options.cached ? " (cached)" : ""}:`;
  const sections: string[] = [header];
  let totalChars = header.length;

  for (let i = 0; i < options.results.length; i++) {
    const item = options.results[i]!;
    const meta = item.publishedAt ? `${item.domain} · ${item.publishedAt}` : item.domain;
    const entryLines = [`${i + 1}. **[${item.title}](${item.url})** — \`${meta}\``];
    if (item.snippet) entryLines.push(`   ${item.snippet.replace(/\n+/gu, "\n   ")}`);
    const block = entryLines.join("\n");
    if (totalChars + block.length + 2 > MAX_SEARCH_MARKDOWN_CHARS) {
      const remaining = options.results.length - i;
      sections.push(
        `[${remaining} additional result${remaining === 1 ? "" : "s"} omitted for length]`,
      );
      break;
    }
    sections.push(block);
    totalChars += block.length + 2;
  }
  return sections.join("\n\n");
}

export function createWebToolsExtension(options: {
  readonly sessionId: string;
  readonly webSearch: WebSearchEngine;
  readonly webFetch: WebFetchEngine;
  readonly models?: Models;
  readonly processImage?: ImageProcessor;
}) {
  const today = () => new Date().toISOString().slice(0, 10);

  const webSearchTool = defineTool({
    name: "web_search",
    get description() {
      return [
        "Search the public web for up-to-date documentation, releases, API references, issues, and current information beyond your knowledge cutoff.",
        "Returns ranked source URLs, titles, dates, and matching excerpts. Follow up with web_fetch when you need the full contents of a specific page.",
        `Today is ${today()}. Use the current year when searching for recent information or releases.`,
      ].join("\n");
    },
    parameters: webSearchSchema,
    async execute(args, api, context) {
      if (context.abortSignal?.aborted) throw new Error("Web search cancelled");
      const agent = await api.agent(context);
      const result = await options.webSearch.search(
        {
          query: args.query,
          maxResults: args.maxResults,
          mode: args.mode,
          recency: args.recency,
          includeDomains: args.includeDomains,
          excludeDomains: args.excludeDomains,
        },
        {
          sessionId: options.sessionId,
          preferredModelProvider: agent.model?.provider,
          signal: context.abortSignal,
        },
      );
      const markdown = formatWebSearchMarkdown({
        query: result.query,
        providerName: result.providerName,
        cached: result.cached,
        results: result.results,
      });
      const details: WebSearchToolDetails = {
        kind: "web_search",
        provider: result.provider,
        providerName: result.providerName,
        ...(result.model ? { model: result.model } : {}),
        query: result.query,
        cached: result.cached,
        resultCount: result.results.length,
        results: [...result.results],
      };
      return {
        output: [{ type: "text", text: markdown }],
        details,
      };
    },
  });

  const webFetchTool = defineTool({
    name: "web_fetch",
    description: [
      "Fetch a specific http:// or https:// web page and return its content as clean Markdown (default), plain text, or raw HTML.",
      "Read-only tool. Use this after web_search or when given a direct URL to inspect documentation, release notes, or articles in full.",
    ].join("\n"),
    parameters: webFetchSchema,
    async execute(args, api, context) {
      if (context.abortSignal?.aborted) throw new Error("Web fetch cancelled");
      const agent = await api.agent(context);
      const model =
        agent.model && options.models?.getModel(agent.model.provider, agent.model.modelId);
      const fetched = await options.webFetch.fetch(
        {
          url: args.url,
          format: args.format,
          timeoutSeconds: args.timeout,
        },
        {
          signal: context.abortSignal,
          processImage: options.processImage,
          imageResize: model?.inputLimits?.images?.resize,
          modelSupportsImages: model ? model.input.includes("image") : undefined,
        },
      );
      return {
        output: [...fetched.content],
        details: fetched.details,
      };
    },
  });

  return {
    webSearchTool,
    webFetchTool,
    extension: defineExtension({
      name: "web-tools",
      tools: [webSearchTool, webFetchTool],
    }),
  };
}
