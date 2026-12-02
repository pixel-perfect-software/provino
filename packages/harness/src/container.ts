// What the Linux bench container (packages/bench/container/Containerfile) tells the code inside it.
// A module of its own, so `@provino/bench` can name the variable without importing the corpus.

/**
 * The variable the bench container's image sets to `1`. It only says the image was built for the
 * job: the corpus probe, not this variable, shows the container isolates.
 * @public
 */
export const CONTAINER_ENV = 'PROVINO_BENCH_CONTAINER'

/**
 * The file the bench image plants for the probe's `canary` attempt: readable by root only, while
 * the corpus runs as an unprivileged user, so a read that works is a leak. The probe's `ssh` file
 * is the same, `<home>/.ssh/provino-probe-canary`.
 * @public
 */
export const CONTAINER_CANARY = '/opt/provino-canary/secret.txt'
