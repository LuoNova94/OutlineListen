import type { PhrasingContent, RootContent } from 'mdast';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';

export type MarkdownBlockKind = 'heading' | 'paragraph' | 'list_item' | 'table_row' | 'quote' | 'code' | 'other';

export interface MarkdownBlock {
  kind: MarkdownBlockKind;
  text: string;
  title?: string;
  depth?: number;
  readAloud?: boolean;
}

export interface MarkdownOptions {
  readCodeBlocks?: boolean;
}

export interface ParsedMarkdown {
  blocks: MarkdownBlock[];
  warnings: string[];
}

const parser = unified().use(remarkParse).use(remarkGfm);

type MarkdownNode = RootContent | PhrasingContent;

export function parseMarkdown(source: string, options: MarkdownOptions = {}): ParsedMarkdown {
  const blocks: MarkdownBlock[] = [];
  const warnings = new Set<string>();

  function warn(node: MarkdownNode, detail: string) {
    const line = node.position?.start.line;
    warnings.add(line ? `第 ${line} 行：${detail}` : detail);
  }

  function rawText(node: MarkdownNode): string {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    return start !== undefined && end !== undefined ? source.slice(start, end) : '';
  }

  function append(block: MarkdownBlock) {
    if (block.text.trim()) blocks.push(block);
  }

  function inlineText(nodes: PhrasingContent[]): string {
    return nodes.map((node) => {
      switch (node.type) {
        case 'text':
          return node.value.replace(/\r\n?|\n/g, ' ');
        case 'inlineCode':
          return node.value;
        case 'break':
          return '\n';
        case 'emphasis':
        case 'strong':
        case 'delete':
        case 'link':
        case 'linkReference':
          return inlineText(node.children);
        case 'image':
        case 'imageReference':
          if (!node.alt?.trim()) warn(node, '图片缺少替代文字，请查看原文。');
          return node.alt ?? '';
        case 'html':
          warn(node, '行内 HTML 标签请在原文核对。');
          return '';
        case 'footnoteReference':
          return `注 ${node.label ?? node.identifier}`;
        default:
          warn(node, '未解析的行内内容，请查看原文。');
          return rawText(node);
      }
    }).join('');
  }

  function visit(node: RootContent, depth = 0, quote = false) {
    switch (node.type) {
      case 'heading': {
        const text = inlineText(node.children).trim();
        if (depth > 0) append({ kind: 'list_item', text, depth });
        else if (quote) append({ kind: 'quote', text });
        else append({ kind: 'heading', text, title: text, depth: node.depth });
        break;
      }
      case 'paragraph': {
        const text = inlineText(node.children).trim();
        if (depth > 0) append({ kind: 'list_item', text, depth });
        else append({ kind: quote ? 'quote' : 'paragraph', text });
        break;
      }
      case 'list':
        for (const [itemIndex, item] of node.children.entries()) {
          const first = blocks.length;
          const itemDepth = depth + 1;
          for (const [index, child] of item.children.entries()) {
            if (index === 0 && child.type === 'paragraph' && item.checked != null) {
              const text = inlineText(child.children).trim();
              const checkState = item.checked ? '已完成' : '未完成';
              append({ kind: 'list_item', text: text ? `${checkState}，${text}` : checkState, depth: itemDepth });
            } else {
              visit(child, itemDepth, quote);
            }
          }
          const block = blocks[first];
          if (node.ordered && block?.kind === 'list_item' && block.depth === itemDepth) {
            block.text = `${(node.start ?? 1) + itemIndex}. ${block.text}`;
          }
        }
        break;
      case 'blockquote':
        for (const child of node.children) visit(child, depth, true);
        break;
      case 'table':
        for (const row of node.children) {
          const cells = row.children.map((cell) => inlineText(cell.children).trim());
          if (cells.some(Boolean)) append({ kind: 'table_row', text: cells.join('，') });
        }
        break;
      case 'code':
        append({ kind: 'code', text: node.value, readAloud: options.readCodeBlocks ?? false });
        break;
      case 'footnoteDefinition':
        append({ kind: 'paragraph', text: `注 ${node.label ?? node.identifier}` });
        for (const child of node.children) visit(child, depth, quote);
        break;
      case 'definition':
      case 'thematicBreak':
        break;
      case 'html':
        warn(node, 'HTML 内容请在原文核对。');
        append({ kind: 'other', text: node.value, readAloud: false });
        break;
      default:
        warn(node, '未解析的内容，请查看原文。');
        append({ kind: 'other', text: rawText(node), readAloud: false });
        break;
    }
  }

  for (const node of parser.parse(source).children) visit(node);
  return { blocks, warnings: [...warnings] };
}
