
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

// Calculate the First Popper multiplier.
function getMultiplier(wins) {
    return Math.min(3, 1 + (wins - 1) * 0.5);
}

// Format popcorn balances without unnecessary decimal places.
function formatPopcorn(amount) {
    return Number(amount).toFixed(1).replace(/\.0$/, "");
}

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
            balance DECIMAL(12,1) NOT NULL DEFAULT 0,
            daily_last_claim BIGINT DEFAULT NULL
        )
    `);

    // Upgrade existing wallets to support half popcorn.
    await pool.query(`
        ALTER TABLE wallets
        MODIFY balance DECIMAL(12,1) NOT NULL DEFAULT 0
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

    // One global First Popper competition.
    await pool.query(`
        CREATE TABLE IF NOT EXISTS first_popper_state (
            id INT PRIMARY KEY,
            current_winner_id VARCHAR(32) DEFAULT NULL,
            consecutive_wins INT NOT NULL DEFAULT 0
        )
    `);

    await pool.execute(`
        INSERT IGNORE INTO first_popper_state
            (id, current_winner_id, consecutive_wins)
        VALUES (1, NULL, 0)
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
                ? formatPopcorn(rows[0].balance)
                : "0";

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

                const [walletRows] = await connection.execute(
                    `SELECT balance, daily_last_claim
                     FROM wallets
                     WHERE user_id = ?
                     FOR UPDATE`,
                    [interaction.user.id]
                );

                const wallet = walletRows[0];
                const now = Date.now();
                const lastClaim = Number(wallet.daily_last_claim || 0);

                if (lastClaim && now - lastClaim < DAILY_COOLDOWN) {
                    await connection.rollback();

                    const remaining =
                        DAILY_COOLDOWN - (now - lastClaim);

                    const hours = Math.floor(remaining / 3600000);
                    const minutes = Math.ceil(
                        (remaining % 3600000) / 60000
                    );

                    await interaction.reply({
                        content:
                            `⏳ You've already claimed your daily reward! ` +
                            `Come back in **${hours}h ${minutes}m**.`,
                        ephemeral: true
                    });

                    return;
                }

                // Read the current global multiplier.
                const [stateRows] = await connection.execute(
                    `SELECT consecutive_wins
                     FROM first_popper_state
                     WHERE id = 1
                     FOR SHARE`
                );

                const wins = Number(stateRows[0].consecutive_wins);
                const multiplier = wins > 0
                    ? getMultiplier(wins)
                    : 1;

                const reward = DAILY_REWARD * multiplier;

                await connection.execute(
                    `UPDATE wallets
                     SET balance = balance + ?,
                         daily_last_claim = ?
                     WHERE user_id = ?`,
                    [reward, now, interaction.user.id]
                );

                await connection.commit();

                const newBalance =
                    Number(wallet.balance) + reward;

                const embed = new EmbedBuilder()
                    .setColor(0xF1C40F)
                    .setTitle("🍿 Daily Reward Claimed!")
                    .setDescription(
                        `You received **${formatPopcorn(reward)} 🍿**!\n\n` +
                        `Multiplier: **${multiplier}x**\n` +
                        `Your new balance is **${formatPopcorn(newBalance)} 🍿**.`
                    )
                    .setFooter({
                        text: "Come back tomorrow for more!"
                    })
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

// FIRST POPPER REACTION SYSTEM
client.on("messageReactionAdd", async (reaction, user) => {
    try {
        if (user.bot) return;

        if (reaction.partial) {
            await reaction.fetch();
        }

        if (reaction.message.partial) {
            await reaction.message.fetch();
        }

        const message = reaction.message;

        if (!message.guild) return;
        if (!message.author) return;
        if (message.author.id !== BRICKKERNEL_ID) return;
        if (reaction.emoji.name !== "🍿") return;

        const connection = await pool.getConnection();

        let resultData = null;

        try {
            await connection.beginTransaction();

            // Prevent multiple awards for the same message.
            const [insertResult] = await connection.execute(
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

            if (insertResult.affectedRows === 0) {
                await connection.rollback();
                return;
            }

            // Lock the global competition state.
            const [stateRows] = await connection.execute(
                `SELECT current_winner_id, consecutive_wins
                 FROM first_popper_state
                 WHERE id = 1
                 FOR UPDATE`
            );

            const state = stateRows[0];

            let wins;

            if (state.current_winner_id === user.id) {
                wins = Number(state.consecutive_wins) + 1;
            } else {
                wins = 1;
            }

            const multiplier = getMultiplier(wins);
            const reward = REACTION_REWARD * multiplier;

            // Update the global competition.
            await connection.execute(
                `UPDATE first_popper_state
                 SET current_winner_id = ?,
                     consecutive_wins = ?
                 WHERE id = 1`,
                [user.id, wins]
            );

            // Award the winner.
            await connection.execute(
                `INSERT INTO wallets (user_id, balance)
                 VALUES (?, ?)
                 ON DUPLICATE KEY UPDATE
                    balance = balance + VALUES(balance)`,
                [user.id, reward]
            );

            await connection.commit();

            resultData = {
                wins,
                multiplier,
                reward
            };

        } catch (error) {
            await connection.rollback();
            throw error;
        } finally {
            connection.release();
        }

        if (!resultData) return;

        // Get the user's new balance.
        const [walletRows] = await pool.execute(
            "SELECT balance FROM wallets WHERE user_id = ?",
            [user.id]
        );

        const balance = formatPopcorn(walletRows[0].balance);

        // Find the configured announcement channel.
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
                `**Reward:** ${formatPopcorn(resultData.reward)} 🍿\n` +
                `**Multiplier:** ${resultData.multiplier}x\n` +
                `**Consecutive wins:** ${resultData.wins}\n` +
                `**New balance:** ${balance} 🍿`
            )
            .setFooter({ text: "Brick Popcorn" })
            .setTimestamp();

        await announcementChannel.send({ embeds: [embed] });

        console.log(
            `🍿 ${user.tag} earned ${resultData.reward} popcorn ` +
            `at ${resultData.multiplier}x (${resultData.wins} consecutive wins).`
        );

    } catch (error) {
        console.error("❌ Reaction reward error:", error);
    }
});

startBot();