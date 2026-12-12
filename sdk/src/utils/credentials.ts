import type { PostOptions, PostOptionsWithCredentials } from "../types/post";

export const getCredentialsFromEnv = (): PostOptions => {
  const options: PostOptions = {};

  const envVars = {
    x: {
      clientId: process.env.X_CLIENT_ID,
      clientSecret: process.env.X_CLIENT_SECRET,
      accessToken: process.env.X_ACCESS_TOKEN,
      refreshToken: process.env.X_REFRESH_TOKEN,
      expiresAt: process.env.X_EXPIRES_AT,
    },
    telegram: {
      botToken: process.env.TELEGRAM_BOT_TOKEN,
    },
    youtube: {
      clientId: process.env.YOUTUBE_CLIENT_ID,
      clientSecret: process.env.YOUTUBE_CLIENT_SECRET,
      refreshToken: process.env.YOUTUBE_REFRESH_TOKEN,
    },
    facebook: {
      pageAccessToken: process.env.FACEBOOK_PAGE_ACCESS_TOKEN,
      pageId: process.env.FACEBOOK_PAGE_ID,
    },
    instagram: {
      accessToken: process.env.INSTAGRAM_ACCESS_TOKEN,
      businessAccountId: process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID,
    },
    tiktok: {
      accessToken: process.env.TIKTOK_ACCESS_TOKEN,
    },
    bluesky: {
      accessToken: process.env.BLUESKY_ACCESS_TOKEN,
      refreshToken: process.env.BLUESKY_REFRESH_TOKEN,
      did: process.env.BLUESKY_DID,
      pdsUrl: process.env.BLUESKY_PDS_URL,
    },
    threads: {
      accessToken: process.env.THREADS_ACCESS_TOKEN,
      userId: process.env.THREADS_USER_ID,
    },
    linkedin: {
      accessToken: process.env.LINKEDIN_ACCESS_TOKEN,
      memberId: process.env.LINKEDIN_MEMBER_ID,
    },
    pinterest: {
      accessToken: process.env.PINTEREST_ACCESS_TOKEN,
      boardId: process.env.PINTEREST_BOARD_ID,
    },
    lemmy: {
      instanceUrl: process.env.LEMMY_INSTANCE_URL,
      community: process.env.LEMMY_COMMUNITY,
      accessToken: process.env.LEMMY_ACCESS_TOKEN,
    },
    wordpress: { siteId: process.env.WORDPRESS_SITE_ID, accessToken: process.env.WORDPRESS_ACCESS_TOKEN },
    mastodon: { instanceUrl: process.env.MASTODON_INSTANCE_URL, accessToken: process.env.MASTODON_ACCESS_TOKEN },
    misskey: { instanceUrl: process.env.MISSKEY_INSTANCE_URL, accessToken: process.env.MISSKEY_ACCESS_TOKEN },
    peertube: {
      instanceUrl: process.env.PEERTUBE_INSTANCE_URL,
      accessToken: process.env.PEERTUBE_ACCESS_TOKEN,
      channelId: Number(process.env.PEERTUBE_CHANNEL_ID),
      channelName: process.env.PEERTUBE_CHANNEL_NAME,
    },
    steem: { username: process.env.STEEM_USERNAME, postingKey: process.env.STEEM_POSTING_KEY },
    vimeo: { accessToken: process.env.VIMEO_ACCESS_TOKEN },
    forem: { instanceUrl: process.env.FOREM_INSTANCE_URL, apiKey: process.env.FOREM_API_KEY },
  };

  // OAuth 2.0 user credentials: signalled by X_CLIENT_ID. At least one of accessToken
  // or refreshToken is required. clientSecret is only needed for confidential refresh.
  if (envVars.x.clientId && (envVars.x.accessToken || envVars.x.refreshToken)) {
    const expiresAtNum = envVars.x.expiresAt ? Number(envVars.x.expiresAt) : undefined;
    options.x = {
      credentials: {
        clientId: envVars.x.clientId,
        ...(envVars.x.clientSecret ? { clientSecret: envVars.x.clientSecret } : {}),
        ...(envVars.x.accessToken ? { accessToken: envVars.x.accessToken } : {}),
        ...(envVars.x.refreshToken ? { refreshToken: envVars.x.refreshToken } : {}),
        ...(expiresAtNum && Number.isFinite(expiresAtNum) ? { expiresAt: expiresAtNum } : {}),
      },
    };
  }

  if (envVars.telegram.botToken) {
    options.telegram = { chatId: "", credentials: { botToken: envVars.telegram.botToken! } };
  }

  if (Object.values(envVars.youtube).every(Boolean)) {
    options.youtube = {
      credentials: {
        clientId: envVars.youtube.clientId!,
        clientSecret: envVars.youtube.clientSecret!,
        refreshToken: envVars.youtube.refreshToken!,
      },
    };
  }

  if (Object.values(envVars.facebook).every(Boolean)) {
    options.facebook = {
      credentials: {
        pageAccessToken: envVars.facebook.pageAccessToken!,
        pageId: envVars.facebook.pageId!,
      },
    };
  }

  if (Object.values(envVars.instagram).every(Boolean)) {
    options.instagram = {
      credentials: {
        accessToken: envVars.instagram.accessToken!,
        businessAccountId: envVars.instagram.businessAccountId!,
      },
    };
  }

  if (Object.values(envVars.tiktok).every(Boolean)) {
    options.tiktok = {
      credentials: {
        accessToken: envVars.tiktok.accessToken!,
      },
    };
  }

  if (envVars.bluesky.accessToken && envVars.bluesky.did && envVars.bluesky.pdsUrl) {
    options.bluesky = {
      credentials: {
        accessToken: envVars.bluesky.accessToken,
        refreshToken: envVars.bluesky.refreshToken,
        did: envVars.bluesky.did,
        pdsUrl: envVars.bluesky.pdsUrl,
      },
    };
  }

  if (Object.values(envVars.threads).every(Boolean)) {
    options.threads = {
      credentials: {
        accessToken: envVars.threads.accessToken!,
        userId: envVars.threads.userId!,
      },
    };
  }

  if (Object.values(envVars.linkedin).every(Boolean)) {
    options.linkedin = {
      credentials: {
        accessToken: envVars.linkedin.accessToken!,
        memberId: envVars.linkedin.memberId!,
      },
    };
  }

  if (Object.values(envVars.pinterest).every(Boolean)) {
    options.pinterest = {
      boardId: envVars.pinterest.boardId!,
      credentials: {
        accessToken: envVars.pinterest.accessToken!,
      },
    };
  }
  const { DISCORD_BOT_TOKEN: botToken, DISCORD_CHANNEL_ID: channelId } = process.env;
  if (botToken && channelId) options.discord = { credentials: { botToken, channelId } };
  const {
    DISCOURSE_INSTANCE_URL: instanceUrl,
    DISCOURSE_API_KEY: apiKey,
    DISCOURSE_USERNAME: username,
    DISCOURSE_CATEGORY_ID: category,
  } = process.env;
  if (instanceUrl && username && apiKey && category)
    options.discourse = { credentials: { instanceUrl, apiKey, username, categoryId: Number(category) } };
  if (envVars.lemmy.instanceUrl && envVars.lemmy.community && envVars.lemmy.accessToken)
    options.lemmy = {
      credentials: {
        instanceUrl: envVars.lemmy.instanceUrl,
        community: envVars.lemmy.community,
        accessToken: envVars.lemmy.accessToken,
      },
    };
  if (envVars.wordpress.siteId && envVars.wordpress.accessToken)
    options.wordpress = {
      credentials: { siteId: envVars.wordpress.siteId, accessToken: envVars.wordpress.accessToken },
    };
  if (envVars.mastodon.instanceUrl && envVars.mastodon.accessToken)
    options.mastodon = {
      credentials: { instanceUrl: envVars.mastodon.instanceUrl, accessToken: envVars.mastodon.accessToken },
    };
  if (envVars.misskey.instanceUrl && envVars.misskey.accessToken)
    options.misskey = {
      credentials: { instanceUrl: envVars.misskey.instanceUrl, accessToken: envVars.misskey.accessToken },
    };
  const pt = envVars.peertube;
  if (pt.instanceUrl && pt.accessToken && pt.channelName && Number.isSafeInteger(pt.channelId) && pt.channelId > 0)
    options.peertube = {
      credentials: {
        instanceUrl: pt.instanceUrl,
        accessToken: pt.accessToken,
        channelId: pt.channelId,
        channelName: pt.channelName,
      },
    };
  if (envVars.steem.username && envVars.steem.postingKey)
    options.steem = { credentials: { username: envVars.steem.username, postingKey: envVars.steem.postingKey } };
  if (envVars.vimeo.accessToken) options.vimeo = { credentials: { accessToken: envVars.vimeo.accessToken } };
  if (
    process.env.GITHUB_DISCUSSIONS_ACCESS_TOKEN &&
    process.env.GITHUB_DISCUSSIONS_REPOSITORY &&
    process.env.GITHUB_DISCUSSIONS_CATEGORY
  )
    options.github = {
      credentials: {
        accessToken: process.env.GITHUB_DISCUSSIONS_ACCESS_TOKEN,
        repository: process.env.GITHUB_DISCUSSIONS_REPOSITORY,
        category: process.env.GITHUB_DISCUSSIONS_CATEGORY,
      },
    };
  if (process.env.FARCASTER_SIGNER_KEY && process.env.FARCASTER_INSTANCE_URL && process.env.FARCASTER_FID)
    options.farcaster = {
      credentials: {
        accessToken: process.env.FARCASTER_SIGNER_KEY,
        instanceUrl: process.env.FARCASTER_INSTANCE_URL,
        fid: process.env.FARCASTER_FID,
      },
    };
  if (process.env.NOSTR_SOCIAL_NSEC && process.env.NOSTR_RELAYS)
    options.nostr = {
      credentials: {
        accessToken: process.env.NOSTR_SOCIAL_NSEC,
        relays: process.env.NOSTR_RELAYS.split(",").map((url) => url.trim()),
      },
    };
  if (process.env.HIVE_USERNAME && process.env.HIVE_POSTING_KEY)
    options.hive = { credentials: { username: process.env.HIVE_USERNAME, postingKey: process.env.HIVE_POSTING_KEY } };
  if (process.env.MATRIX_ACCESS_TOKEN && process.env.MATRIX_INSTANCE_URL && process.env.MATRIX_ROOM_ID)
    options.matrix = {
      credentials: {
        accessToken: process.env.MATRIX_ACCESS_TOKEN,
        instanceUrl: process.env.MATRIX_INSTANCE_URL,
        roomId: process.env.MATRIX_ROOM_ID,
      },
    };
  if (envVars.forem.instanceUrl && envVars.forem.apiKey)
    options.forem = { credentials: { instanceUrl: envVars.forem.instanceUrl, apiKey: envVars.forem.apiKey } };

  return options;
};

export const mergeOptions = (envOptions: PostOptions, userOptions?: PostOptions): PostOptionsWithCredentials => {
  if (!userOptions) return envOptions as PostOptionsWithCredentials;

  const merged = {
    ...envOptions,
    ...userOptions,
    x: userOptions.x
      ? { ...envOptions.x, ...userOptions.x, credentials: userOptions.x.credentials || envOptions.x?.credentials }
      : envOptions.x,
    telegram: userOptions.telegram
      ? {
          ...envOptions.telegram,
          ...userOptions.telegram,
          credentials: userOptions.telegram.credentials || envOptions.telegram?.credentials,
        }
      : envOptions.telegram,
    youtube: userOptions.youtube
      ? {
          ...envOptions.youtube,
          ...userOptions.youtube,
          credentials: userOptions.youtube.credentials || envOptions.youtube?.credentials,
        }
      : envOptions.youtube,
    facebook: userOptions.facebook
      ? {
          ...envOptions.facebook,
          ...userOptions.facebook,
          credentials: userOptions.facebook.credentials || envOptions.facebook?.credentials,
        }
      : envOptions.facebook,
    instagram: userOptions.instagram
      ? {
          ...envOptions.instagram,
          ...userOptions.instagram,
          credentials: userOptions.instagram.credentials || envOptions.instagram?.credentials,
        }
      : envOptions.instagram,
    tiktok: userOptions.tiktok
      ? {
          ...envOptions.tiktok,
          ...userOptions.tiktok,
          credentials: userOptions.tiktok.credentials || envOptions.tiktok?.credentials,
        }
      : envOptions.tiktok,
    bluesky: userOptions.bluesky
      ? {
          ...envOptions.bluesky,
          ...userOptions.bluesky,
          credentials: userOptions.bluesky.credentials || envOptions.bluesky?.credentials,
        }
      : envOptions.bluesky,
    threads: userOptions.threads
      ? {
          ...envOptions.threads,
          ...userOptions.threads,
          credentials: userOptions.threads.credentials || envOptions.threads?.credentials,
        }
      : envOptions.threads,
    linkedin: userOptions.linkedin
      ? {
          ...envOptions.linkedin,
          ...userOptions.linkedin,
          credentials: userOptions.linkedin.credentials || envOptions.linkedin?.credentials,
        }
      : envOptions.linkedin,
    pinterest: userOptions.pinterest
      ? {
          ...envOptions.pinterest,
          ...userOptions.pinterest,
          credentials: userOptions.pinterest.credentials || envOptions.pinterest?.credentials,
        }
      : envOptions.pinterest,
    discord: userOptions.discord
      ? {
          ...envOptions.discord,
          ...userOptions.discord,
          credentials: userOptions.discord.credentials || envOptions.discord?.credentials,
        }
      : envOptions.discord,
    github: userOptions.github
      ? {
          ...envOptions.github,
          ...userOptions.github,
          credentials: userOptions.github.credentials || envOptions.github?.credentials,
        }
      : envOptions.github,
    farcaster: userOptions.farcaster
      ? {
          ...envOptions.farcaster,
          ...userOptions.farcaster,
          credentials: userOptions.farcaster.credentials || envOptions.farcaster?.credentials,
        }
      : envOptions.farcaster,
    matrix: userOptions.matrix
      ? {
          ...envOptions.matrix,
          ...userOptions.matrix,
          credentials: userOptions.matrix.credentials || envOptions.matrix?.credentials,
        }
      : envOptions.matrix,
    nostr: userOptions.nostr
      ? {
          ...envOptions.nostr,
          ...userOptions.nostr,
          credentials: userOptions.nostr.credentials || envOptions.nostr?.credentials,
        }
      : envOptions.nostr,
    discourse: userOptions.discourse
      ? {
          ...envOptions.discourse,
          ...userOptions.discourse,
          credentials: userOptions.discourse.credentials || envOptions.discourse?.credentials,
        }
      : envOptions.discourse,
    wordpress: userOptions.wordpress
      ? {
          ...envOptions.wordpress,
          ...userOptions.wordpress,
          credentials: userOptions.wordpress.credentials ?? envOptions.wordpress?.credentials,
        }
      : envOptions.wordpress,
    hive: userOptions.hive
      ? {
          ...envOptions.hive,
          ...userOptions.hive,
          credentials: userOptions.hive.credentials ?? envOptions.hive?.credentials,
        }
      : envOptions.hive,
    lemmy: userOptions.lemmy
      ? {
          ...envOptions.lemmy,
          ...userOptions.lemmy,
          credentials: userOptions.lemmy.credentials ?? envOptions.lemmy?.credentials,
        }
      : envOptions.lemmy,
    mastodon: userOptions.mastodon
      ? {
          ...envOptions.mastodon,
          ...userOptions.mastodon,
          credentials: userOptions.mastodon.credentials || envOptions.mastodon?.credentials,
        }
      : envOptions.mastodon,
    misskey: userOptions.misskey
      ? {
          ...envOptions.misskey,
          ...userOptions.misskey,
          credentials: userOptions.misskey.credentials || envOptions.misskey?.credentials,
        }
      : envOptions.misskey,
    peertube: userOptions.peertube
      ? {
          ...envOptions.peertube,
          ...userOptions.peertube,
          credentials: userOptions.peertube.credentials || envOptions.peertube?.credentials,
        }
      : envOptions.peertube,
    steem: userOptions.steem
      ? {
          ...envOptions.steem,
          ...userOptions.steem,
          credentials: userOptions.steem.credentials || envOptions.steem?.credentials,
        }
      : envOptions.steem,
    vimeo: userOptions.vimeo
      ? {
          ...envOptions.vimeo,
          ...userOptions.vimeo,
          credentials: userOptions.vimeo.credentials || envOptions.vimeo?.credentials,
        }
      : envOptions.vimeo,
    forem: userOptions.forem
      ? {
          ...envOptions.forem,
          ...userOptions.forem,
          credentials: userOptions.forem.credentials || envOptions.forem?.credentials,
        }
      : envOptions.forem,
  };

  return merged as PostOptionsWithCredentials;
};
