import passport from "passport";
import { Strategy as GoogleStrategy } from "passport-google-oauth20";
import { ENV } from "../config/env";
import { upsertByProvider } from "../db/accounts.repository";
import { sign } from "./jwt";
import { getAvatarUrl } from "../db/player.repository";

if (ENV.OAUTH_GOOGLE_CLIENT_ID) {
  passport.use(
    new GoogleStrategy(
      {
        clientID: ENV.OAUTH_GOOGLE_CLIENT_ID,
        clientSecret: ENV.OAUTH_GOOGLE_CLIENT_SECRET,
        callbackURL: ENV.OAUTH_GOOGLE_CALLBACK_URL,
        passReqToCallback: true,
      },
      async (_req, _accessToken, _refreshToken, profile, done) => {
        try {
          const providerAccountId = profile.id;
          const displayName = profile.displayName || "Google User";
          const result = await upsertByProvider(
            "google",
            providerAccountId,
            displayName,
          );
          const avatarUrl = await getAvatarUrl(result.playerId);
          const token = sign({
            playerId: result.playerId,
            accountId: result.accountId,
            displayName: result.displayName,
            avatarUrl: avatarUrl ?? undefined,
          });
          const user = { token, ...result };
          done(null, user);
        } catch (err) {
          done(err as Error);
        }
      },
    ),
  );
}

export default passport;
