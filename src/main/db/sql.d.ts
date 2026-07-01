// Vite `?raw` imports (SQL migration files) resolve to their file contents as a
// string. Declared here so the main-process tsconfig sees the type.
declare module '*.sql?raw' {
  const content: string
  export default content
}
