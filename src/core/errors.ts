export enum ExitCode {
  OK = 0,
  GENERAL_ERROR = 1,
  USAGE_ERROR = 2,
  INPUT_ERROR = 3,
  TIMEOUT = 4,
  DATA_FORMAT_ERROR = 5,
}

type Details = Record<string, unknown>;

export class DatacastError extends Error {
  constructor(
    readonly code: string,
    message = code,
    readonly exitCode = ExitCode.GENERAL_ERROR,
    readonly details?: Details,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = new.target.name;
  }
}

export class UsageError extends DatacastError {
  constructor(code: string, message = code, details?: Details) {
    super(code, message, ExitCode.USAGE_ERROR, details);
  }
}

export class InputError extends DatacastError {
  constructor(code: string, message = code, details?: Details, options?: ErrorOptions) {
    super(code, message, ExitCode.INPUT_ERROR, details, options);
  }
}

export class TimeoutError extends DatacastError {
  constructor(code = "TIMEOUT", message = code, details?: Details) {
    super(code, message, ExitCode.TIMEOUT, details);
  }
}

export class DataFormatError extends DatacastError {
  constructor(code: string, message = code, details?: Details, options?: ErrorOptions) {
    super(code, message, ExitCode.DATA_FORMAT_ERROR, details, options);
  }
}
