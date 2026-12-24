import { SignInLinkPage } from "@/components/SignInLinkPage.tsx";
import { signInLinkHandlers } from "@/lib/sign_in_link.ts";
import { define } from "@/utils.ts";

/** A mailed sign-in link. */
export const handlers = signInLinkHandlers("email");

export default define.page<typeof handlers>(({ data }) => <SignInLinkPage data={data} />);
