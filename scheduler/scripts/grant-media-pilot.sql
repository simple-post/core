-- Run separately after both services have been deployed. No email-based automatic grants.
INSERT INTO user_feature ("userId",feature)
SELECT id,'MEDIA'::"Feature" FROM "user"
WHERE "emailVerified" AND encode(sha256(convert_to(lower(trim(email)), 'UTF8')), 'hex') =
'3d9d82478f4488975088e1a0ac1cc091b8ddb955fc407fe7c2c887c5c9d3c988'
ON CONFLICT DO NOTHING;
