import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { createRuntime } from '../../infrastructure/runtime.js'
import { captureMcpRuntimeInfo } from './runtime-info.js'
import { createMcpServer } from './server.js'

const runtimeInfo = await captureMcpRuntimeInfo(new URL(import.meta.url))
// Recover a dropped initial socket before an MCP host can mark the child failed.
// The retry stops once connected, so migrations and tool calls are not replayed.
const runtime = await createRuntime({ retryPostgresStartupConnection: true })
const server = createMcpServer(runtime.service, runtimeInfo)
const transport = new StdioServerTransport()

const close = async () => {
  await server.close()
  await runtime.close()
}
process.once('SIGINT', () => void close())
process.once('SIGTERM', () => void close())

await server.connect(transport)
