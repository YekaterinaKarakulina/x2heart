// pnpm sim: play the gym into X2 until every workout ends, or for --sec
// seconds, while the trainer screen reads it.
//
//   pnpm sim [--initdir <dir> | --gw <host:port> --token <t>] [--n 40] [--sec 0] ...
//
// With no --initdir, --gw or --fake, the instance $X2INITDIR names.
import { MakeLink } from './cluster.ts'
import { ParseOpts, USAGE } from './args.ts'
import { RunGym } from './gym.ts'
import { ServeFake } from './fakews.ts'

const { gym, target, values } = ParseOpts(process.argv.slice(2), {})
if (values.help || target === null) {
  console.log(`usage: pnpm sim [options]\n${USAGE}`)
  process.exit(values.help ? 0 : 1)
}
if ('fake' in target && values.serve !== undefined) {
  const { port } = await ServeFake(target.fake, Number(values.serve))
  console.log(`sim.serve  gw:127.0.0.1:${port}`)
}
const runs = await RunGym({ ...gym, link: () => MakeLink(target), log: (l) => console.log(l) })
const failed = runs.filter((r) => r.error)
for (const r of failed) {
  console.log(`sim.error  user:${r.user}  ${r.error}`)
}
console.log(`sim.done  members:${runs.length}  failed:${failed.length}`)
process.exit(failed.length ? 1 : 0)
