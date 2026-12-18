import { DOMParser } from '@xmldom/xmldom';
import xpath from 'xpath';

/**
 * Query an XML blob with XPath
 */
export const queryXPath = (xml: string, query?: string) => {
  const document = new DOMParser().parseFromString(xml, 'text/xml');
  if (query === undefined) {
    throw new Error('Must pass an XPath query.');
  }
  const selectedValues = xpath.select(query, document as unknown as Node); // https://github.com/xmldom/xmldom/issues/724

  // Single values returned can be of type string (e.g. string(), substring()), number (e.g. count(), sum()), or boolean (e.g. boolean())
  if (typeof selectedValues === 'string' || typeof selectedValues === 'number' || typeof selectedValues === 'boolean') {
    const str = String(selectedValues);
    return [{ outer: str, inner: str }];
  }

  return (selectedValues as Node[])
    .filter(sv => xpath.isAttribute(sv) || xpath.isElement(sv) || xpath.isTextNode(sv))
    .map(selectedValue => {
      const outer = selectedValue.toString().trim();
      if (xpath.isAttribute(selectedValue)) {
        return { outer, inner: selectedValue.nodeValue };
      }
      if (xpath.isElement(selectedValue)) {
        return { outer, inner: selectedValue.childNodes.toString() };
      }
      if (xpath.isTextNode(selectedValue)) {
        return { outer, inner: selectedValue.toString().trim() };
      }
      return { outer, inner: null };
    });
};
