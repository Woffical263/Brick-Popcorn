
const {
    Client,
    GatewayIntentBits,
    Partials,
    REST,
    Routes,
    SlashCommandBuilder,
    EmbedBuilder
} = require("discord.js");

const { initializeDatabase, pool } = require("./database/database");

// Create the Discord client
const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.GuildMessageReactions
    ],
    partials: [
        Partials.Message,
        Partials.Channel,
        Partials.Reaction,
        Partials.User
    ]
});

// Bot startup
async function startBot() {
    try {
        console.log("🍿 Starting Brick Popcorn...");

        // Connect to MySQL
        await initializeDatabase();

        // Log in to Discord
        await client.login(process.env.DISCORD_TOKEN);

    } catch (error) {
        console.error("❌ Failed to start Brick Popcorn:", error);
        process.exit(1);
    }
}

// When the bot is ready
client.once("ready", () => {
    console.log(`🍿 Brick Popcorn is online as ${client.user.tag}!`);
});

startBot();
