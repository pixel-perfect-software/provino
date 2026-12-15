---
"@provino/types": patch
"@provino/transform": patch
---

The parts of a transform service that runs a project's Jest transformer once for a whole run: the messages between a worker and the service (`TransformServiceRequest`, `TransformServiceReply`, `TransformServiceClient`), the service's core and a worker-side host that asks it (`createHostService`, `createRemoteJestHost`), and a hosted store in the transform cache directory that holds what the service made. Nothing starts a service yet, so a run behaves as before.
