import CodeMirror, { type Document, type Editor } from 'codemirror'
import { useLayoutEffect, useRef } from 'react'

import 'codemirror/lib/codemirror.css'
import 'codemirror/addon/dialog/dialog.css'
import 'codemirror/addon/fold/foldgutter.css'
import 'codemirror/addon/dialog/dialog'
import 'codemirror/addon/edit/closebrackets'
import 'codemirror/addon/edit/matchbrackets'
import 'codemirror/addon/fold/foldcode'
import 'codemirror/addon/fold/foldgutter'
import 'codemirror/addon/fold/brace-fold'
import 'codemirror/addon/fold/indent-fold'
import 'codemirror/addon/fold/markdown-fold'
import 'codemirror/addon/search/searchcursor'
import 'codemirror/addon/search/search'
import 'codemirror/addon/search/jump-to-line'
import 'codemirror/mode/meta'
import 'codemirror/mode/javascript/javascript'
import 'codemirror/mode/jsx/jsx'
import 'codemirror/mode/css/css'
import 'codemirror/mode/xml/xml'
import 'codemirror/mode/htmlmixed/htmlmixed'
import 'codemirror/mode/markdown/markdown'
import 'codemirror/mode/yaml/yaml'
import 'codemirror/mode/python/python'
import 'codemirror/mode/shell/shell'
import 'codemirror/mode/sql/sql'
import 'codemirror/mode/clike/clike'
import 'codemirror/mode/rust/rust'
import 'codemirror/mode/go/go'
import './editor.css'

export function createDocument(path: string, content: string) {
  const language = CodeMirror.findModeByFileName(path.split('/').at(-1) ?? path)
  const mode = language && CodeMirror.modes[language.mode] ? language.mime : 'text/plain'
  const separator = content.match(/\r\n|\n|\r/)?.[0] ?? '\n'
  return new CodeMirror.Doc(content.split(/\r\n|\n|\r/), mode, 0, separator)
}

type Props = {
  document: Document
  path: string
  onChange: () => void
  onCursor: (text: string) => void
  onSave: () => void
  editor: React.RefObject<Editor | null>
}

export function CodeEditor({ document, path, onChange, onCursor, onSave, editor }: Props) {
  const host = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    if (!host.current) return
    const instance = CodeMirror(host.current, {
      value: document,
      lineNumbers: true,
      indentUnit: 2,
      autoCloseBrackets: true,
      matchBrackets: true,
      foldGutter: true,
      gutters: ['CodeMirror-linenumbers', 'CodeMirror-foldgutter'],
      screenReaderLabel: path,
      inputStyle: 'contenteditable',
      extraKeys: {
        'Ctrl-S': onSave,
        'Cmd-S': onSave,
        'Ctrl-F': 'findPersistent',
        'Cmd-F': 'findPersistent',
        'Ctrl-G': 'jumpToLine',
        'Cmd-G': 'jumpToLine',
      },
    })
    const input = instance.getInputField()
    input.setAttribute('role', 'textbox')
    input.setAttribute('aria-multiline', 'true')
    editor.current = instance
    const updateCursor = () => {
      const { line, ch } = instance.getCursor()
      onCursor(`${line + 1}:${ch + 1}`)
    }
    instance.on('change', onChange)
    instance.on('cursorActivity', updateCursor)
    updateCursor()
    return () => {
      instance.swapDoc(new CodeMirror.Doc('', 'text/plain', 0, '\n'))
      instance.getWrapperElement().remove()
      editor.current = null
    }
  }, [document, path, editor, onChange, onCursor, onSave])

  return <div ref={host} className="cez-code-editor min-h-0 flex-1" />
}
