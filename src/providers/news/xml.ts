export interface XmlElement {
  readonly name: string
  readonly attributes: Readonly<Record<string, string>>
  readonly children: readonly XmlChild[]
}

export type XmlChild = XmlElement | string

interface MutableXmlElement {
  name: string
  attributes: Record<string, string>
  children: XmlChild[]
}

export class XmlParseError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'XmlParseError'
  }
}

const MAX_XML_NODES = 50_000
const MAX_XML_DEPTH = 100
const NAME_START = /^[A-Za-z_][A-Za-z0-9_.:-]*/

function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9A-Fa-f]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (entity, body: string) => {
    if (body === 'amp') return '&'
    if (body === 'lt') return '<'
    if (body === 'gt') return '>'
    if (body === 'quot') return '"'
    if (body === 'apos') return "'"
    if (body.startsWith('#x') || body.startsWith('#X')) {
      const codePoint = Number.parseInt(body.slice(2), 16)
      return Number.isFinite(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff
        ? String.fromCodePoint(codePoint)
        : entity
    }
    const codePoint = Number.parseInt(body.slice(1), 10)
    return Number.isFinite(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff
      ? String.fromCodePoint(codePoint)
      : entity
  })
}

function findTagEnd(xml: string, start: number): number {
  let quote: string | undefined
  for (let index = start; index < xml.length; index += 1) {
    const character = xml[index]
    if (quote !== undefined) {
      if (character === quote) quote = undefined
      continue
    }
    if (character === '"' || character === "'") {
      quote = character
      continue
    }
    if (character === '>') return index
  }
  throw new XmlParseError('Unterminated XML tag')
}

function parseOpeningTag(source: string): { name: string; attributes: Record<string, string>; selfClosing: boolean } {
  let index = 0
  while (index < source.length && /\s/.test(source[index] ?? '')) index += 1
  const nameMatch = NAME_START.exec(source.slice(index))
  if (nameMatch === null) throw new XmlParseError('Invalid XML element name')
  const name = nameMatch[0]
  index += name.length
  const attributes: Record<string, string> = {}

  while (index < source.length) {
    while (index < source.length && /\s/.test(source[index] ?? '')) index += 1
    if (index >= source.length || source[index] === '/') break
    const attributeMatch = NAME_START.exec(source.slice(index))
    if (attributeMatch === null) throw new XmlParseError(`Invalid attribute in <${name}>`)
    const attributeName = attributeMatch[0]
    index += attributeName.length
    while (index < source.length && /\s/.test(source[index] ?? '')) index += 1
    if (source[index] !== '=') throw new XmlParseError(`Missing = for attribute ${attributeName}`)
    index += 1
    while (index < source.length && /\s/.test(source[index] ?? '')) index += 1
    const quote = source[index]
    if (quote !== '"' && quote !== "'") throw new XmlParseError(`Unquoted attribute ${attributeName}`)
    index += 1
    const valueStart = index
    while (index < source.length && source[index] !== quote) {
      if (source[index] === '<') throw new XmlParseError(`Invalid < in attribute ${attributeName}`)
      index += 1
    }
    if (index >= source.length) throw new XmlParseError(`Unterminated attribute ${attributeName}`)
    const rawValue = source.slice(valueStart, index)
    index += 1
    if (Object.hasOwn(attributes, attributeName)) throw new XmlParseError(`Duplicate attribute ${attributeName}`)
    attributes[attributeName] = decodeEntities(rawValue)
  }

  while (index < source.length && /\s/.test(source[index] ?? '')) index += 1
  if (index < source.length && source[index] === '/') index += 1
  while (index < source.length && /\s/.test(source[index] ?? '')) index += 1
  if (index !== source.length) throw new XmlParseError(`Unexpected content in <${name}>`)
  return { name, attributes, selfClosing: source.trimEnd().endsWith('/') }
}

export function parseXml(xml: string): XmlElement {
  if (typeof xml !== 'string') throw new XmlParseError('XML input must be a string')
  const input = xml.startsWith('\uFEFF') ? xml.slice(1) : xml
  const stack: MutableXmlElement[] = []
  let root: XmlElement | undefined
  let nodeCount = 0
  let index = 0

  const append = (child: XmlChild): void => {
    const parent = stack[stack.length - 1]
    if (parent === undefined) {
      if (typeof child !== 'string' || child.trim() !== '') throw new XmlParseError('Text outside root element')
      return
    }
    parent.children.push(child)
  }

  while (index < input.length) {
    if (input[index] !== '<') {
      const nextTag = input.indexOf('<', index)
      const end = nextTag === -1 ? input.length : nextTag
      const text = decodeEntities(input.slice(index, end))
      append(text)
      index = end
      continue
    }

    if (input.startsWith('<!--', index)) {
      const end = input.indexOf('-->', index + 4)
      if (end === -1) throw new XmlParseError('Unterminated XML comment')
      index = end + 3
      continue
    }

    if (input.startsWith('<![CDATA[', index)) {
      const end = input.indexOf(']]>', index + 9)
      if (end === -1) throw new XmlParseError('Unterminated CDATA section')
      if (stack.length === 0) throw new XmlParseError('CDATA outside root element')
      append(input.slice(index + 9, end))
      index = end + 3
      continue
    }

    if (input.startsWith('<?', index)) {
      const end = input.indexOf('?>', index + 2)
      if (end === -1) throw new XmlParseError('Unterminated processing instruction')
      index = end + 2
      continue
    }

    if (input.slice(index, index + 9).toUpperCase() === '<!DOCTYPE') {
      throw new XmlParseError('DOCTYPE is not supported')
    }

    if (input.startsWith('<!', index)) throw new XmlParseError('Unsupported XML declaration')

    if (input.startsWith('</', index)) {
      const end = input.indexOf('>', index + 2)
      if (end === -1) throw new XmlParseError('Unterminated closing tag')
      const name = input.slice(index + 2, end).trim()
      const current = stack.pop()
      if (current === undefined || current.name !== name) {
        throw new XmlParseError(`Mismatched closing tag </${name}>`)
      }
      index = end + 1
      continue
    }

    const end = findTagEnd(input, index + 1)
    const source = input.slice(index + 1, end)
    const { name, attributes, selfClosing } = parseOpeningTag(source)
    nodeCount += 1
    if (nodeCount > MAX_XML_NODES) throw new XmlParseError('XML node limit exceeded')
    if (stack.length >= MAX_XML_DEPTH) throw new XmlParseError('XML nesting limit exceeded')
    const node: MutableXmlElement = { name, attributes, children: [] }
    if (stack.length === 0) {
      if (root !== undefined) throw new XmlParseError('Multiple root elements')
      root = node
    } else {
      stack[stack.length - 1]?.children.push(node)
    }
    if (!selfClosing) stack.push(node)
    index = end + 1
  }

  if (stack.length > 0) throw new XmlParseError(`Unclosed element <${stack[stack.length - 1]?.name ?? 'unknown'}>`)
  if (root === undefined) throw new XmlParseError('Missing root element')
  return root
}

export function xmlLocalName(name: string): string {
  return (name.split(':').pop() ?? name).toLowerCase()
}

export function xmlAttribute(element: XmlElement, name: string): string | undefined {
  return element.attributes[name]
}

export function xmlChildren(element: XmlElement, localName: string): XmlElement[] {
  const wanted = localName.toLowerCase()
  return element.children.filter((child): child is XmlElement => typeof child !== 'string' && xmlLocalName(child.name) === wanted)
}

export function xmlFirstChild(element: XmlElement, localName: string): XmlElement | undefined {
  const wanted = localName.toLowerCase()
  return element.children.find((child): child is XmlElement => typeof child !== 'string' && xmlLocalName(child.name) === wanted)
}

export function xmlText(element: XmlElement): string {
  const collect = (node: XmlElement): string => node.children.map((child) => typeof child === 'string' ? child : collect(child)).join('')
  return collect(element)
}
