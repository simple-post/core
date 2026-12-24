-- Optional answer to "How did you hear about SimplePost?". NULL means not answered.
-- Additive and nullable, so the previous release keeps working. Options are validated in the app.
ALTER TABLE "user" ADD COLUMN "signupSource" TEXT;
