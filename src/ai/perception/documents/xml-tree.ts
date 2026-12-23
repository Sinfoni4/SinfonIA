import { SaxesParser } from 'saxes';

/**
 * SPE F4 (decision 1a): an XML file as a small tree, for files that anyone may have written. No
 * document type (so no entities of its own and nothing to fetch), a limit on size, depth and number
 * of elements, and a file that is not well formed is refused. The attachments and the signature of an
 * e-invoice are left out. An error has a code and never the content of the file.
 */

export type EInvoiceErrorCode =
  | 'xml_too_large'
  | 'xml_malformed'
  | 'xml_encoding'
  | 'xml_doctype'
  | 'xml_too_complex'
  | 'xml_not_invoice'
  | 'xml_simplified'
  | 'p7m_corrupt'
  | 'p7m_no_content';

export class EInvoiceError extends Error {
  constructor(readonly code: EInvoiceErrorCode) {
    super(`E-invoice not read: ${code}`);
    this.name = 'EInvoiceError';
  }
}

export type XmlNode = {
  /** Without its prefix. */
  name: string;
  attributes: Readonly<Record<string, string>>;
  text: string;
  children: XmlNode[];
};

/** The limit of the SdI for one file (technical specifications 1.9.1). */
export const MAX_XML_BYTES = 5 * 1024 * 1024;
const MAX_DEPTH = 40;
const MAX_ELEMENTS = 200_000;
/** Read past, never kept. */
const LEFT_OUT = new Set(['Attachment', 'Signature']);

const ENCODINGS: Readonly<Record<string, string>> = {
  'utf-8': 'utf-8',
  utf8: 'utf-8',
  'us-ascii': 'utf-8',
  'iso-8859-1': 'windows-1252',
  'iso-8859-15': 'iso-8859-15',
  'windows-1252': 'windows-1252',
  'utf-16': 'utf-16le',
};

function decode(content: Buffer): string {
  let encoding = 'utf-8';
  if (content[0] === 0xff && content[1] === 0xfe) encoding = 'utf-16le';
  else if (content[0] === 0xfe && content[1] === 0xff) encoding = 'utf-16be';
  else if (!(content[0] === 0xef && content[1] === 0xbb && content[2] === 0xbf)) {
    const head = content.subarray(0, 200).toString('latin1');
    const declared = /^\s*<\?xml[^>]*?\bencoding\s*=\s*["']([\w.-]+)["']/.exec(head)?.[1];
    if (declared) {
      encoding = ENCODINGS[declared.toLowerCase()] ?? '';
      if (!encoding) throw new EInvoiceError('xml_encoding');
    }
  }
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(content);
  } catch {
    throw new EInvoiceError('xml_encoding');
  }
}

const localName = (name: string) => name.slice(name.indexOf(':') + 1);

export function parseXml(content: Buffer): XmlNode {
  if (content.length > MAX_XML_BYTES) throw new EInvoiceError('xml_too_large');
  const text = decode(content);
  const parser = new SaxesParser({ position: false });
  const stack: Array<{ node: XmlNode; parts: string[] }> = [];
  let root: XmlNode | null = null;
  let elements = 0;
  /** Depth inside an element left out; 0 outside. */
  let skipping = 0;

  parser.on('error', () => {
    throw new EInvoiceError('xml_malformed');
  });
  parser.on('doctype', () => {
    throw new EInvoiceError('xml_doctype');
  });
  parser.on('opentag', (tag) => {
    elements += 1;
    if (elements > MAX_ELEMENTS || stack.length + skipping >= MAX_DEPTH) {
      throw new EInvoiceError('xml_too_complex');
    }
    const name = localName(tag.name);
    if (skipping > 0 || LEFT_OUT.has(name)) {
      skipping += 1;
      return;
    }
    const node: XmlNode = {
      name,
      attributes: tag.attributes as Record<string, string>,
      text: '',
      children: [],
    };
    const parent = stack.at(-1);
    if (parent) parent.node.children.push(node);
    else root = node;
    stack.push({ node, parts: [] });
  });
  const addText = (value: string) => {
    if (skipping === 0) stack.at(-1)?.parts.push(value);
  };
  parser.on('text', addText);
  parser.on('cdata', addText);
  parser.on('closetag', () => {
    if (skipping > 0) {
      skipping -= 1;
      return;
    }
    const closed = stack.pop();
    if (closed) closed.node.text = closed.parts.join('').replace(/\s+/g, ' ').trim();
  });

  try {
    parser.write(text).close();
  } catch (err: unknown) {
    if (err instanceof EInvoiceError) throw err;
    throw new EInvoiceError('xml_malformed');
  }
  if (!root) throw new EInvoiceError('xml_malformed');
  return root;
}

export const childrenOf = (node: XmlNode | null | undefined, name: string): XmlNode[] =>
  node?.children.filter((c) => c.name === name) ?? [];

/** The first element at a path («DatiGenerali/DatiGeneraliDocumento/Numero»), or null. */
export function find(node: XmlNode | null | undefined, path: string): XmlNode | null {
  let current: XmlNode | null = node ?? null;
  for (const name of path.split('/')) {
    current = current?.children.find((c) => c.name === name) ?? null;
    if (!current) return null;
  }
  return current;
}

/** Its text, or null when it is not there or empty. */
export const textAt = (node: XmlNode | null | undefined, path: string): string | null =>
  find(node, path)?.text || null;
