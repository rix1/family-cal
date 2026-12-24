import { SignInLinkPage } from "@/components/SignInLinkPage.tsx";
import { signInLinkHandlers } from "@/lib/sign_in_link.ts";
import { define } from "@/utils.ts";

/** A personal link: signs its owner in on as many devices as they like. */
export const handlers = signInLinkHandlers("personal");

export default define.page<typeof handlers>(({ data }) => <SignInLinkPage data={data} />);
