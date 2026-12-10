declare module 'codemirror' {
  export interface Document {
    getValue(): string
  }

  export interface Editor {
    on(event: 'change' | 'cursorActivity', listener: () => void): void
    getCursor(): { line: number; ch: number }
    getInputField(): HTMLElement
    getWrapperElement(): HTMLElement
    execCommand(command: string): void
    focus(): void
    swapDoc(document: Document): Document
  }

  interface Options {
    value: Document
    lineNumbers: boolean
    indentUnit: number
    matchBrackets: boolean
    autoCloseBrackets: boolean
    foldGutter: boolean
    gutters: string[]
    screenReaderLabel: string
    inputStyle: 'contenteditable'
    extraKeys: Record<string, string | ((editor: Editor) => void)>
  }

  interface CodeMirror {
    (host: HTMLElement, options: Options): Editor
    Doc: new (content: string | string[], mode: string, lineNumber: number, lineSeparator: string) => Document
    modes: Record<string, unknown>
    findModeByFileName(name: string): { mode: string; mime: string } | undefined
  }

  const CodeMirror: CodeMirror
  export default CodeMirror
}

declare module 'codemirror/addon/*'
declare module 'codemirror/mode/*'
