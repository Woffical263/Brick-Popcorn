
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

const DAILY_REWARD = 10;
const DAILY_COOLDOWN = 24 * 60 * 60 * 1000;

// Slash commands
const commands = [
    new SlashCommandBuilder()
        .setName("balance")
        .setDescription("Check your Brick Popcorn balance."),

    new SlashCommandBuilder()
        .setName("daily")
        .setDescription("Claim your daily 10 Brick Popcorn!")
].map(command => command.toJSON());

// Create database tables
async function setupDatabase() {
    await pool.query(`
        CREATE TABLE IF NOT EXISTS wallets (
            user_id VARCHAR(32) PRIMARY KEY,
            balance BIGINT NOT NULL DEFAULT 0,
            daily_last_claim BIGINT DEFAULT NULL
        )
    `);

    console.log("🍿 Economy database tables ready!");
}

// Register slash commands
async function registerCommands() {
    const rest = new REST({ version: "10" })
        .setToken(process.env.DISCORD_TOKEN);

    await rest.put(
        Routes.applicationCommands(client.user.id),
        { body: commands }
    );

    console.log("🍿 Slash commands registered!");
}

// Bot startup
async function startBot() {
    try {
        console.log("🍿 Starting Brick Popcorn...");

        if (!process.env.DISCORD_TOKEN) {
            throw new Error("DISCORD_TOKEN is missing!");
        }

        await initializeDatabase();
        await setupDatabase();

        await client.login(process.env.DISCORD_TOKEN);

    } catch (error) {
        console.error("❌ Failed to start Brick Popcorn:", error);
        process.exit(1);
    }
}

// When Discord is ready
client.once("clientReady", async () => {
    console.log(`🍿 Brick Popcorn is online as ${client.user.tag}!`);

    try {
        await registerCommands();
    } catch (error) {
        console.error("❌ Failed to register commands:", error);
    }
});

// Handle slash commands
client.on("interactionCreate", async interaction => {
    if (!interaction.isChatInputCommand()) return;

    try {
        // BALANCE COMMAND
        if (interaction.commandName === "balance") {
            const [rows] = await pool.execute(
                "SELECT balance FROM wallets WHERE user_id = ?",
                [interaction.user.id]
            );

            const balance = rows.length ? rows[0].balance : 0;

            const embed = new EmbedBuilder()
                .setColor(0xF1C40F)
                .setTitle("🍿 Your Popcorn Balance")
                .setDescription(
                    `${interaction.user} owns **${balance} 🍿**!`
                )
                .setFooter({ text: "Brick Popcorn Economy" })
                .setTimestamp();

            await interaction.reply({ embeds: [embed] });
        }

        // DAILY COMMAND
        else if (interaction.commandName === "daily") {
            const connection = await pool.getConnection();

            try {
                await connection.beginTransaction();

                await connection.execute(
                    `INSERT IGNORE INTO wallets (user_id, balance)
                     VALUES (?, 0)`,
                    [interaction.user.id]
                );

                const [rows] = await connection.execute(
                    `SELECT balance, daily_last_claim
                     FROM wallets
                     WHERE user_id = ?
                     FOR UPDATE`,
                    [interaction.user.id]
                );

                const wallet = rows[0];
                const now = Date.now();
                const lastClaim = Number(wallet.daily_last_claim || 0);

                if (lastClaim && now - lastClaim < DAILY_COOLDOWN) {
                    await connection.rollback();

                    const remaining = DAILY_COOLDOWN - (now - lastClaim);
                    const hours = Math.floor(remaining / 3600000);
                    const minutes = Math.ceil(
                        (remaining % 3600000) / 60000
                    );

                    await interaction.reply({
                        content: `⏳ You've already claimed your daily reward! Come back in **${hours}h ${minutes}m**.`,
                        ephemeral: true
                    });

                    return;
                }

                await connection.execute(
                    `UPDATE wallets
                     SET balance = balance + ?,
                         daily_last_claim = ?
                     WHERE user_id = ?`,
                    [DAILY_REWARD, now, interaction.user.id]
                );

                await connection.commit();

                const newBalance = Number(wallet.balance) + DAILY_REWARD;

                const embed = new EmbedBuilder()
                    .setColor(0xF1C40F)
                    .setTitle("🍿 Daily Reward Claimed!")
                    .setDescription(
                        `You received **${DAILY_REWARD} 🍿**!\n\n` +
                        `Your new balance is **${newBalance} 🍿**.`
                    )
                    .setFooter({ text: "Come back tomorrow for more!" })
                    .setTimestamp();

                await interaction.reply({ embeds: [embed] });

            } catch (error) {
                await connection.rollback();
                throw error;
            } finally {
                connection.release();
            }
        }

    } catch (error) {
        console.error("❌ Command error:", error);

        const response = {
            content: "❌ Something went wrong while processing your command.",
            ephemeral: true
        };

        if (interaction.replied || interaction.deferred) {
            await interaction.followUp(response).catch(() => {});
        } else {
            await interaction.reply(response).catch(() => {});
        }
    }
});

startBot();