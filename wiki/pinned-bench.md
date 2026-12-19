# The pinned bench machine

How to set up a Linux machine so that a benchmark number can be labelled `pinned`, the strictest label. It exists and the bench can record it, but the 1.0 release is not decided on it. Every number from `provino-bench` carries a label ([the rules](../.claude/rules/benchmarks.md)); `pinned` means the protocol ran on a quiet, fixed-clock machine, inside a container with no network, on cores nothing else uses. The bench reads each condition from the machine, records it, and refuses the label when one doesn't hold, so nothing here is taken on trust.

Nothing about the machine is assumed: its CPU, core count and OS are detected and written into every record. The examples use an 8-core host with cores 2 to 5 for the bench; replace them with your own.

Everything runs as `root` (or through `sudo`) on the host and starts containers with root's container engine, because a rootless engine can't set `--cpuset-cpus` until its cgroup delegation is configured. `podman` is used below; `docker` takes the same arguments.

## 1. Host install

A recent Linux with a kernel that exposes `/sys/devices/system/cpu/cpu*/cpufreq`, `git`, a container engine (`podman` or `docker`) and `cpupower` or `lscpu` for looking around. A virtual machine usually hides the frequency controls, and then `provino-bench tuning` fails on the governor and turbo: use real hardware.

Keep the machine quiet while it measures: no desktop session (`systemctl set-default multi-user.target` and reboot), no other jobs, and the update timers off:

```
systemctl disable --now apt-daily.timer apt-daily-upgrade.timer unattended-upgrades.service
```

(Other distributions: the equivalent timers for their package manager.)

## 2. Kernel command line (once, then a reboot each)

**SMT off.** Add `nosmt` to the kernel command line. In `/etc/default/grub`, put it in `GRUB_CMDLINE_LINUX_DEFAULT`, then regenerate the config (`update-grub` on Debian and Ubuntu, `grub2-mkconfig -o /boot/grub2/grub.cfg` on Fedora) and reboot. Check:

```
cat /sys/devices/system/cpu/smt/control
lscpu -e
```

`smt/control` should say `off` (or `notsupported` for a CPU with no SMT).

**Pick the bench cores.** With SMT off, `lscpu -e` lists one line per core. Pick a block of physical cores on one socket (`NODE` column) and leave core 0 to the operating system. If the CPU has several L3 caches (`L3` column), keep the block inside one.

**Isolate them.** Add `isolcpus=2-5 nohz_full=2-5 rcu_nocbs=2-5` (your cores) to the same line, regenerate, reboot. Check:

```
cat /sys/devices/system/cpu/isolated
```

It should print your cores.

## 3. Clock settings (every boot)

These are in `/sys`, so they reset on reboot. Run them again after every boot, before every day's run.

```
echo performance | sudo tee /sys/devices/system/cpu/cpu*/cpufreq/scaling_governor
cat /sys/devices/system/cpu/cpu0/cpufreq/scaling_driver
```

Turbo has a different switch by driver, and the bench reads whichever exists (if several exist, all must be off):

- Intel (`intel_pstate` driver): `echo 1 | sudo tee /sys/devices/system/cpu/intel_pstate/no_turbo`
- AMD, and `acpi-cpufreq`: `echo 0 | sudo tee /sys/devices/system/cpu/cpufreq/boost`

If the driver exposes neither file, the bench reports turbo as `unknown` and refuses the label. Say so in an issue with the `scaling_driver` and `lscpu` output rather than working around it.

## 4. Build the image

From a fresh clone (not a worktree), at the commit to measure, with the network on:

```
git clone git@github.com:pixel-perfect-software/provino.git provino-bench && cd provino-bench
git checkout <commit>
podman build -f packages/bench/container/Containerfile -t provino-bench .
```

The image holds the Node and pnpm `mise.toml` pins, this repository installed (`pnpm install --frozen-lockfile`) and built, and nothing else. The tree must be clean: a record on a dirty tree is refused. The final user is unprivileged (`node`), and the image plants two root-only files that the corpus probe must fail to read.

## 5. Check the machine

Every timed run and every corpus run starts the container with no network, the bench cores pinned and no capabilities. Results go to a named volume:

```
podman run --rm --network none --cpuset-cpus=2-5 --cpuset-mems=0 --cap-drop=ALL --security-opt no-new-privileges -v provino-bench-results:/work/packages/bench/.results provino-bench tuning
```

`provino-bench tuning` prints each condition as `ok` or `FAIL`, and for a failure the host command that fixes it (the commands above). All must be `ok` before anything is timed. `provino-bench run` and `kill-check` run the same check first for `--label pinned` and stop with `BENCH_NOT_PINNED`, naming what failed, before any run starts.

| Condition  | Holds when                                                                                        |
| ---------- | ------------------------------------------------------------------------------------------------- |
| `container` | `PROVINO_BENCH_CONTAINER=1` (the image sets it)                                                  |
| `network`   | no network interface but loopback (`--network none`)                                              |
| `governor`  | every pinned core's `scaling_governor` is `performance`                                           |
| `turbo`     | turbo or boost is off, read from the file the driver has                                          |
| `smt`       | `smt/control` is `off`, `forceoff` or `notsupported`                                             |
| `pinned`    | the process may run on fewer cores than are online (`--cpuset-cpus`)                              |
| `isolated`  | every pinned core is in `/sys/devices/system/cpu/isolated`                                        |

## 6. Day 1 of the 3-day check

The bar (T12.14) is that Jest's median on `app-500` reproduces within plus or minus 2% across 3 days. Each day, after steps 3 and 5, time Jest alone on that suite (10 warm and 5 cold runs, about as long as one suite of the kill-check):

```
podman run --rm --network none --cpuset-cpus=2-5 --cpuset-mems=0 --cap-drop=ALL --security-opt no-new-privileges -v provino-bench-results:/work/packages/bench/.results provino-bench run app-500 --runner jest --label pinned
```

The record is written to the volume, named by its time, suite and commit, and prints its summary. A `pinned` record keeps the CPU model, core count, RAM, kernel, Node version, each runner's version, and the tuning above (governor, turbo and where it was read, SMT, pinned, isolated and online cores, container, network, load average).

Use the same image on every day, and don't touch the settings between days. A day is a UTC calendar day; two records on one day are two samples but one day.

## 7. Days 2 and 3, and the verdict

Repeat step 3 (after any reboot), step 5 and step 6 on two more calendar days. Then compare the saved records:

```
podman run --rm --network none --entrypoint sh -v provino-bench-results:/work/packages/bench/.results provino-bench -c 'pnpm provino-bench pinned-days packages/bench/.results/*-app-500-*.json'
```

`pinned-days` passes (exit 0) when the records cover at least 3 different days and each record's Jest median, warm and cold, is within 2% of the mean of all of them. It fails when a record is not `pinned`, was on an untuned machine, came from another machine, CPU, Node, Jest version or pinned-core set, or has no Jest `app-500` result: no record is skipped. A failing check means the machine is not yet quiet enough: read the deviations it prints, fix the cause (a background job, a clock setting that came back after a reboot) and start the 3 days again.

## 8. The corpus, with the network off

The corpus runs third-party code, so it only runs from your own terminal. The fetch and the first install need the network and run in a container that has it; everything that executes the repositories' tests runs with none. Both share one volume:

```
podman run --rm -v provino-corpus:/corpus --entrypoint pnpm provino-bench provino-harness corpus fetch --all
podman run --rm -v provino-corpus:/corpus --entrypoint pnpm provino-bench provino-harness corpus install --all
podman run --rm --network none -v provino-corpus:/corpus --entrypoint pnpm provino-bench provino-harness corpus probe
```

On macOS the corpus is isolated by a `sandbox-exec` profile. Inside this container there is no profile to apply, so `probe` shows that the container itself holds. It makes the same attempts (TCP, DNS, HTTPS, a host socket, the planted canary and ssh files) and refuses to pass unless: each network attempt failed **and** the network namespace holds nothing but loopback; no well-known host socket (the container engine's, the system bus, the ssh agent) connected (this check is best-effort: it tries those paths only, and the verdict line says so); and the two root-only files could not be read as the unprivileged user (a denial, not just "no such file"). Every other `corpus` command that runs third-party code repeats the probe first and stops on a failure. Offline reinstalls and runs use `--network none` and, for timed runs, the same `--cpuset-cpus` as above.

The kill-check reads each R6 repository's parity against its first reference run and its committed flaky list, so the five need their reference runs, made in this container (a Mac's runs are not in the volume):

```
podman run --rm --network none -v provino-corpus:/corpus --entrypoint pnpm provino-bench provino-harness corpus run jest-extended react-hook-form mobx swr styled-components
```

The kill-check times Provino as a user installs it: packed from the image's build and installed under the corpus volume (`/corpus/_provino/`). That install may reach the registry for Provino's own dependencies, so make it first in a container that has the network; it runs no repository's code. Give it and the kill-check the same volume for pnpm's store, so the install's links into the store still resolve with the network off:

```
podman run --rm -v provino-corpus:/corpus -v provino-pnpm-store:/home/node/.local/share/pnpm --entrypoint pnpm provino-bench provino-harness corpus candidate
```

The kill-check reuses an install of the same build and makes it again only when the build changed (a new image).

## 9. The kill-check

Only after the 3-day check passes, on a day the machine is tuned (steps 3 and 5):

```
podman run --rm --network none --cpuset-cpus=2-5 --cpuset-mems=0 --cap-drop=ALL --security-opt no-new-privileges -v provino-bench-results:/work/packages/bench/.results -v provino-corpus:/corpus -v provino-pnpm-store:/home/node/.local/share/pnpm provino-bench kill-check --label pinned
```

It measures all seven R6 suites: the two generated ones, and the five corpus repositories from step 8, each against its own installed Jest in one prepared tree, with the probe run first (it stops every corpus suite on a failure). Each corpus suite is reported on its own: one that isn't installed, has no reference run or fails to prepare fails its checks, and the others keep their results. Each corpus suite is 32 timed runs (a warm-up, 10 warm and 5 cold runs per runner) plus one clone and `prepare`, the untimed `--showConfig` run and, when the build changed, one candidate run for the parity read, then the floor pass: one untimed in-band run of each runner (two more runs a suite, about 3 to 6 minutes for all five, estimated and not measured). From the reference runs' wall times on a recent Mac (5 to 25 s each; mobx is the longest, with a `prepare` of about 10 s), the five take about 30 to 40 minutes on top of the generated ones: a `local` estimate, and a lower bound, since a cold run is slower than a reference run.

A corpus suite's Provino runs count when they exit 0, or when they exit as the stored candidate run of the same build did with the same failed and total test counts in their summary line: styled-components' one declared failing test makes every Provino run exit 1, and those runs count at that exit with matching counts. A run that fails for any other reason (any suite) keeps the last 200 lines of its output in a `.log` file beside the record, named `<record>.<suite>.<runner>-<tier>.<phase>-<n>.log`, and its progress line names it.

The verdict is the kill-check's own (the speed gate is on warm runs; cold speed ratios are reported): it is provisional unless the label is `pinned` and every suite ran. The record goes to the volume (`podman volume inspect provino-bench-results` shows where, or run `podman run --rm -v provino-bench-results:/r --entrypoint cat provino-bench /r/<file>`).

## Troubleshooting

- **`BENCH_NOT_PINNED` on `container` or `network`:** the command lacks `--network none`, or it isn't the image's own (`PROVINO_BENCH_CONTAINER` is unset).
- **`pinned` fails with all cores allowed:** `--cpuset-cpus` is missing, or the engine ignored it (rootless without cpuset delegation). Run the engine as root.
- **`isolated` fails after a reboot:** the kernel command line lost `isolcpus`; check `cat /proc/cmdline`.
- **`governor` is `unreadable`:** the pinned cores have no `cpufreq` directory: a virtual machine, or a driver that doesn't expose one.
- **The 3-day check fails by a little on one day:** don't drop the record. Find what ran then (`journalctl`), fix it, and repeat the days.
