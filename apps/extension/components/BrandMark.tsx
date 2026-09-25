import { useState } from "react";
// The manifest's own icon, so a rebrand (new files in public/icon/) carries
// into the dialogs. Inlined into the bundle as a data: URL: on a web page an
// extension URL would need a web-accessible resource that any site can probe.
import icon from "../public/icon/96.png?inline";

/**
 * The product's logo in a dialog's top-left corner (Modal's `mark`): the plan
 * picker and the sign-in wall. A page whose Content-Security-Policy refuses
 * data: images gets no mark; the dialog is whole without it.
 */
export default function BrandMark() {
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  return <img src={icon} alt="" width={32} height={32} className="size-8" onError={() => setFailed(true)} />;
}
