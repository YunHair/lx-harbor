import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const suites = ['test/bridge/bridge.test.mjs', 'test/harbor.test.mjs', 'test/trackferry.test.mjs']
let failed = 0
for (const suite of suites) {
  console.log(`\n===== ${suite} =====`)
  const r = spawnSync(process.execPath, [path.join(root, suite)], { cwd: root, stdio: 'inherit' })
  if (r.status !== 0) failed++
}
if (failed) {
  console.error(`\n${failed} 个测试套件失败`)
  process.exit(1)
}
console.log('\n全部统一服务测试通过')
