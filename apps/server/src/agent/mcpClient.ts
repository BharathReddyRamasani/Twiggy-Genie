import { Client, StreamableHTTPClientTransport, type Tool } from '@modelcontextprotocol/client';

export interface DiscoveredMcpTool {
  name: string;
  description: string;
  inputSchema: Tool['inputSchema'];
}

export interface McpToolCallOutput {
  isError: boolean;
  rawText: string;
  parsed: unknown;
}

/**
 * Official MCP v2 SDK client (@modelcontextprotocol/client) connecting over
 * stateless Streamable HTTP to /mcp using the authenticated user's Bearer JWT.
 */
export class GenieMcpClient {
  private client: Client | null = null;
  private transport: StreamableHTTPClientTransport | null = null;

  constructor(
    private readonly mcpUrl: string,
    private readonly bearerToken: string
  ) {}

  public async connect(): Promise<void> {
    this.transport = new StreamableHTTPClientTransport(new URL(this.mcpUrl), {
      requestInit: {
        headers: {
          Authorization: `Bearer ${this.bearerToken}`,
        },
      },
    });
    this.client = new Client(
      { name: 'twiggy-genie-agent', version: '2.0.0' },
      { capabilities: {} }
    );
    await this.client.connect(this.transport);
  }

  public async listTools(): Promise<DiscoveredMcpTool[]> {
    if (!this.client) throw new Error('MCP client is not connected.');
    const res = await this.client.listTools();
    return res.tools.map((t) => ({
      name: t.name,
      description: t.description ?? '',
      inputSchema: t.inputSchema,
    }));
  }

  public async callTool(name: string, args: Record<string, unknown>): Promise<McpToolCallOutput> {
    if (!this.client) throw new Error('MCP client is not connected.');
    const res = await this.client.callTool({ name, arguments: args });
    const content = Array.isArray(res.content) ? res.content : [];
    const textPart = content.find(
      (c): c is { type: 'text'; text: string } =>
        typeof c === 'object' && c !== null && (c as { type?: string }).type === 'text'
    );
    const rawText = textPart?.text ?? '';
    let parsed: unknown = rawText;
    try {
      parsed = rawText ? JSON.parse(rawText) : null;
    } catch {
      parsed = rawText;
    }
    return {
      isError: Boolean(res.isError),
      rawText,
      parsed,
    };
  }

  public async close(): Promise<void> {
    if (this.client) {
      await this.client.close().catch(() => {});
      this.client = null;
    }
    if (this.transport) {
      await this.transport.close().catch(() => {});
      this.transport = null;
    }
  }
}
