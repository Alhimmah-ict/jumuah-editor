export type JumuahEvent = "job.progress" | "setup.progress" | "obs.status";

declare global {
  interface Window {
    jumuah: {
      invoke(channel: string, args: unknown): Promise<unknown>;
      on(event: JumuahEvent, cb: (payload: unknown) => void): () => void;
    };
  }
}
