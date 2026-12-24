import type { components, paths } from "./api.js";

type Method = "get" | "post" | "put" | "patch" | "delete";
export type Schemas = components["schemas"];

/** The paths that have this method. */
type Path<M extends Method> = { [P in keyof paths]: paths[P][M] extends { responses: unknown } ? P : never }[keyof paths];

/** unknown where the API description does not say what comes back. */
type Json<R> = R extends { content: { "application/json": infer T } } ? T : unknown;
type Good<R> = { [S in keyof R & (200 | 201 | 202)]: Json<R[S]> }[keyof R & (200 | 201 | 202)];
type Answer<O> = O extends { responses: infer R } ? Good<R> : never;

type Params<O> = O extends { parameters: { path: infer T } } ? { params: T } : {};
type Query<O> = O extends { parameters: { query: infer T } }
  ? { query: T }
  : O extends { parameters: { query?: infer T } }
    ? { query?: T }
    : {};
type Content<T> = T extends { "application/json": infer B } ? B : FormData;
type Body<O> = O extends { requestBody: { content: infer T } }
  ? { body: Content<T> }
  : O extends { requestBody?: { content: infer T } }
    ? { body?: Content<T> }
    : {};
type Options<O> = O extends unknown ? Params<O> & Query<O> & Body<O> : never;
type Args<T> = {} extends T ? [options?: T] : [options: T];
type Call<P extends Path<M>, M extends Method> = Args<Options<paths[P][M]>>;

type RowsPath = { [P in Path<"get">]: Answer<paths[P]["get"]> extends { rows: unknown[]; nextCursor?: string | null } ? P : never }[Path<"get">];
type Row<P extends Path<"get">> = Answer<paths[P]["get"]> extends { rows: (infer T)[] } ? T : never;
export type Audit = Answer<paths["/sites/{siteId}/audits/{auditId}"]["get"]>;

export class MonoRanksError extends Error {
  /** HTTP status. Undefined when there was no answer. */
  status?: number;
  code?: string;
  /** The whole error answer. */
  body?: any;
  /** Seconds. */
  retryAfter?: number;
}

export interface ClientOptions {
  apiKey: string;
  baseUrl?: string;
  /** Milliseconds for one try. */
  timeout?: number;
  maxRetries?: number;
}

export class MonoRanks {
  constructor(options: ClientOptions);
  get<P extends Path<"get">>(path: P, ...options: Call<P, "get">): Promise<Answer<paths[P]["get"]>>;
  post<P extends Path<"post">>(path: P, ...options: Call<P, "post">): Promise<Answer<paths[P]["post"]>>;
  put<P extends Path<"put">>(path: P, ...options: Call<P, "put">): Promise<Answer<paths[P]["put"]>>;
  patch<P extends Path<"patch">>(path: P, ...options: Call<P, "patch">): Promise<Answer<paths[P]["patch"]>>;
  delete<P extends Path<"delete">>(path: P, ...options: Call<P, "delete">): Promise<Answer<paths[P]["delete"]>>;
  /** Every row of a paged report, one page at a time. */
  rows<P extends RowsPath>(path: P, ...options: Call<P, "get">): AsyncGenerator<Row<P>, void, void>;
  /** Starts an audit and waits until it is done. Any other end throws. */
  audit(
    siteId: string,
    options?: {
      pageBudget?: number;
      /** Milliseconds between checks. Default 10000. */
      interval?: number;
      /** Milliseconds before giving up with code "still_running". Default 1 hour. The audit itself goes on. */
      maxWait?: number;
      onStatus?: (audit: Audit) => void;
    },
  ): Promise<Audit>;
}

export interface WebhookEvent {
  id: string;
  event: string;
  at: string;
  workspaceId: string;
  siteId?: string;
  [field: string]: any;
}

export function verifyWebhook(
  rawBody: string | Uint8Array,
  headers: Headers | Record<string, string | string[] | undefined>,
  secret: string,
): WebhookEvent;
