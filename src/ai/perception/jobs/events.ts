/** SPE F2a (ADR-004): the outbox message of a job waiting to be read. */
export const PERCEPTION_JOB_QUEUED = 'PERCEPTION_JOB_QUEUED';

export type PerceptionJobPayload = { jobId: string };
