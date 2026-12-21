const {
    Client,
    GatewayIntentBits,
    Partials,
    REST,
    Routes,
    SlashCommandBuilder,
    EmbedBuilder,
    PermissionFlagsBits
} = require("discord.js");

const { initializeDatabase, pool } = require("./database/database");

const BRICKKERNEL_ID =
    process.env.BRICKKERNEL_ID || "1386324047541043353";

const DAILY_REWARD = 10;
const DAILY_COOLDOWN = 24 * 60 * 60 * 1000;
const REACTION_REWARD = 1;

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

// Slash commands
const commands = [
    new SlashCommandBuilder()
        .setName("balance")
        .setDescription("Check your Brick Popcorn balance."),

    new SlashCommandBuilder()
        .setName("daily")
        .setDescription("Claim your daily 10 Brick Popcorn!"),

    new SlashCommandBuilder()
        .setName("setchannel")
        .setDescription("Set the Brick Popcorn announcement channel.")
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),

    new SlashCommandBuilder()
        .setName("disablechannel")
        .setDescription("Disable the dedicated announcement channel.")
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
].map(command => command.toJSON());

// Database setup
async function setupDatabase() {
    await pool.query(`
        CREATE TABLE IF NOT EXISTS wallets (
            user_id VARCHAR(32) PRIMARY KEY,
            balance BIGINT NOT NULL DEFAULT 0,
            daily_last_claim BIGINT DEFAULT NULL
        )
    `);

    await pool.query(`
        CREATE TABLE IF NOT EXISTS guild_settings (
            guild_id VARCHAR(32) PRIMARY KEY,
            announcement_channel_id VARCHAR(32) NOT NULL
        )
    `);

    await pool.query(`
        CREATE TABLE IF NOT EXISTS processed_messages (
            message_id VARCHAR(32) PRIMARY KEY,
            guild_id VARCHAR(32) NOT NULL,
            winner_id VARCHAR(32) NOT NULL,
            channel_id VARCHAR(32) NOT NULL,
            created_at BIGINT NOT NULL
        )
    `);

    console.log("🍿 Economy database tables ready!");
}

// Register commands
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

// Discord ready
client.once("clientReady", async () => {
    console.log(`🍿 Brick Popcorn is online as ${client.user.tag}!`);

    try {
        await registerCommands();
    } catch (error) {
        console.error("❌ Failed to register commands:", error);
    }
});

// Slash command handling
client.on("interactionCreate", async interaction => {
    if (!interaction.isChatInputCommand()) return;

    try {
        // BALANCE
        if (interaction.commandName === "balance") {
            const [rows] = await pool.execute(
                "SELECT balance FROM wallets WHERE user_id = ?",
                [interaction.user.id]
            );

            const balance = rows.length
                ? rows[0].balance
                : 0;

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

        // DAILY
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

                const newBalance =
                    Number(wallet.balance) + DAILY_REWARD;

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

        // SET ANNOUNCEMENT CHANNEL
        else if (interaction.commandName === "setchannel") {
            if (!interaction.guild) {
                return interaction.reply({
                    content: "❌ This command can only be used in a server.",
                    ephemeral: true
                });
            }

            await pool.execute(
                `INSERT INTO guild_settings
                    (guild_id, announcement_channel_id)
                 VALUES (?, ?)
                 ON DUPLICATE KEY UPDATE
                    announcement_channel_id = VALUES(announcement_channel_id)`,
                [interaction.guild.id, interaction.channelId]
            );

            await interaction.reply({
                content:
                    `✅ Brick Popcorn announcements will now be sent to ${interaction.channel}.\n` +
                    `Use /disablechannel to return to the original message channel.`,
                ephemeral: true
            });
        }

        // DISABLE ANNOUNCEMENT CHANNEL
        else if (interaction.commandName === "disablechannel") {
            if (!interaction.guild) {
                return interaction.reply({
                    content: "❌ This command can only be used in a server.",
                    ephemeral: true
                });
            }

            await pool.execute(
                "DELETE FROM guild_settings WHERE guild_id = ?",
                [interaction.guild.id]
            );

            await interaction.reply({
                content:
                    "✅ Dedicated announcement channel disabled. " +
                    "Announcements will now appear where BricKernel posts.",
                ephemeral: true
            });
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

// 🍿 FIRST REACTION REWARD
client.on("messageReactionAdd", async (reaction, user) => {
    try {
        if (user.bot) return;

        // Load partial reaction data if needed
        if (reaction.partial) {
            await reaction.fetch();
        }

        if (reaction.message.partial) {
            await reaction.message.fetch();
        }

        const message = reaction.message;

        if (!message.guild) return;
        if (message.author.id !== BRICKKERNEL_ID) return;
        if (reaction.emoji.name !== "🍿") return;

        const connection = await pool.getConnection();

        let awarded = false;

        try {
            await connection.beginTransaction();

            // A unique message ID ensures only one winner.
            const [result] = await connection.execute(
                `INSERT IGNORE INTO processed_messages
                    (message_id, guild_id, winner_id, channel_id, created_at)
                 VALUES (?, ?, ?, ?, ?)`,
                [
                    message.id,
                    message.guild.id,
                    user.id,
                    message.channelId,
                    Date.now()
                ]
            );

            if (result.affectedRows === 0) {
                await connection.rollback();
                return;
            }

            await connection.execute(
                `INSERT INTO wallets (user_id, balance)
                 VALUES (?, ?)
                 ON DUPLICATE KEY UPDATE
                    balance = balance + VALUES(balance)`,
                [user.id, REACTION_REWARD]
            );

            await connection.commit();
            awarded = true;

        } catch (error) {
            await connection.rollback();
            throw error;
        } finally {
            connection.release();
        }

        if (!awarded) return;

        // Find this server's announcement channel
        const [settings] = await pool.execute(
            `SELECT announcement_channel_id
             FROM guild_settings
             WHERE guild_id = ?`,
            [message.guild.id]
        );

        let announcementChannel = message.channel;

        if (settings.length) {
            const configuredChannel = await client.channels
                .fetch(settings[0].announcement_channel_id)
                .catch(() => null);

            if (
                configuredChannel &&
                configuredChannel.isTextBased() &&
                configuredChannel.guildId === message.guild.id
            ) {
                announcementChannel = configuredChannel;
            }
        }

        const embed = new EmbedBuilder()
            .setColor(0xF1C40F)
            .setTitle("🍿 First Popper!")
            .setDescription(
                `Congratulations ${user}!\n\n` +
                `You were the first to react to [BricKernel's message](${message.url})!\n\n` +
                `You earned **${REACTION_REWARD} 🍿**!`
            )
            .setFooter({ text: "Brick Popcorn" })
            .setTimestamp();

        await announcementChannel.send({ embeds: [embed] });

        console.log(
            `🍿 ${user.tag} earned ${REACTION_REWARD} popcorn from ${message.id}`
        );

    } catch (error) {
        console.error("❌ Reaction reward error:", error);
    }
});

startBot();