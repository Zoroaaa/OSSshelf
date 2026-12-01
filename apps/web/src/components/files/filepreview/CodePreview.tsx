/**
 * CodePreview.tsx
 * 代码预览组件
 */

import { useMemo } from 'react';
import { highlightCode } from './highlightCode';

interface CodePreviewProps {
  textContent: string | null;
  zoomLevel: number;
  detectedLanguage: string;
}

export function CodePreview({ textContent, zoomLevel, detectedLanguage }: CodePreviewProps) {
  const highlightedCode = useMemo(() => {
    if (!textContent) return null;
    return highlightCode(textContent, detectedLanguage);
  }, [textContent, detectedLanguage]);

  return (
    <div className="relative w-full h-full">
      <div className="w-full h-full overflow-auto bg-gray-50 dark:bg-gray-900" style={{ fontSize: `${zoomLevel}%` }}>
        {textContent !== null ? (
          <pre className="p-4 m-0 leading-relaxed">
            <code
              className={`language-${detectedLanguage} hljs text-gray-800 dark:text-gray-200`}
              dangerouslySetInnerHTML={{ __html: highlightedCode || textContent }}
            />
          </pre>
        ) : (
          <div className="flex items-center justify-center h-full">
            <p className="text-center text-muted-foreground text-sm py-8">加载中...</p>
          </div>
        )}
      </div>
    </div>
  );
}
