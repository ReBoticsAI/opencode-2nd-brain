export type BrainErrorCode =
  | "forbidden"
  | "not_found"
  | "invalid"
  | "conflict"
  | "config"
  | "unavailable"
  | "db";

export class BrainError extends Error {
  code: BrainErrorCode;
  constructor(code: BrainErrorCode, message: string) {
    super(message);
    this.name = "BrainError";
    this.code = code;
  }
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
