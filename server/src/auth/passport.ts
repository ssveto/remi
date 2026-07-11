import passport from "passport";
import { Strategy as InstagramStrategy } from "passport-instagram";   // ← was passport-facebook
import { Strategy as GoogleStrategy } from "passport-google-oauth20";
import { ENV } from "../config/env";
import { upsertByProvider } from "../db/accounts.repository";
import { sign } from "./jwt";


if (ENV.OAUTH_INSTAGRAM_CLIENT_ID) {
  passport.use(
    new InstagramStrategy(
      {
        clientID: ENV.OAUTH_INSTAGRAM_CLIENT_ID,
        clientSecret: ENV.OAUTH_INSTAGRAM_CLIENT_SECRET,
        callbackURL: ENV.OAUTH_INSTAGRAM_CALLBACK_URL,
      },
      async (_accessToken, _refreshToken, profile, done) => {
        try {
          const providerAccountId = profile.id;
          const displayName = profile.displayName || "Instagram User";
          const result = await upsertByProvider("instagram", providerAccountId, displayName);
          const token = sign({
            playerId: result.playerId,
            accountId: result.accountId,
            displayName: result.displayName,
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
        const result = await upsertByProvider("google", providerAccountId, displayName);
        const token = sign({
          playerId: result.playerId,
          accountId: result.accountId,
          displayName: result.displayName,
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
