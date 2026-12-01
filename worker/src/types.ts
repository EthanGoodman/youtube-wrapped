/** What every route handler can rely on. */
export interface AppEnv {
  Bindings: Env;
  Variables: {
    /** The signed-in person's id (set by requireUser). */
    userId: string;
  };
}
