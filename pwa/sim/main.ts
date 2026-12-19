// pnpm sim: play the gym into X2 until every workout ends, for --sec seconds,
// or with --continuous until SIGTERM or SIGINT, while the trainer screen
// reads it.
//
//   pnpm sim [--initdir <dir> | --gw <host:port> --token <t>] [--n 40] [--sec 0] [--continuous] ...
//
// With no --initdir, --gw or --fake, the instance $X2INITDIR names.  A stop
// signal ends every workout on the floor, and the gym exits 0.
import { MakeLink } from './cluster.ts'
import { ParseOpts, USAGE } from './args.ts'
import { RunGym, StopSignal } from './gym.ts'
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
const signal = StopSignal()
const runs = await RunGym({ ...gym, link: () => MakeLink(target), log: (l) => console.log(l), signal })
const failed = runs.filter((r) => r.error)
for (const r of failed) {
  console.log(`sim.error  user:${r.user}  ${r.error}`)
}
console.log(`sim.done  members:${runs.length}  failed:${failed.length}`)
process.exit(failed.length && !signal.aborted ? 1 : 0)
