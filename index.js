// Import Express
const express = require("express");
const cors = require("cors");
const dotenv = require("dotenv");

const { MongoClient, ServerApiVersion, ObjectId } = require("mongodb");

dotenv.config();

const app = express();
const port = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());

const uri = `mongodb+srv://${process.env.DB_USER}:${process.env.DB_PASS}@cluster0.2ossgvg.mongodb.net/?retryWrites=true&w=majority&appName=Cluster0`;

// Create a MongoClient with a MongoClientOptions object to set the Stable API version
const client = new MongoClient(uri, {
  serverApi: {
    version: ServerApiVersion.v1,
    strict: true,
    deprecationErrors: true,
  },
});

async function run() {
  try {
    // Connect the client to the server	(optional starting in v4.7)
    await client.connect();

    const usersCollection = client.db("gobangla").collection("users");
    const packagesCollection = client.db("gobangla").collection("packages");
    const guidesCollection = client.db("gobangla").collection("guides");

    // --------------------------- admin apis---------------------------------//

    // GET: user role (and createdAt) by e‑mail
    app.get("/users/:email/role", async (req, res) => {
      try {
        const { email } = req.params;

        if (!email) {
          return res.status(400).json({ message: "Email is required" });
        }

        const user = await usersCollection.findOne({ email });

        if (!user) {
          return res.status(404).json({ message: "User not found" });
        }

        return res.json({
          role: user.role,
          created_at: user.created_at, // send date so the UI can show it
          name: user.name, // (optional) anything else you need
        });
      } catch (err) {
        console.error("GET /users/:email/role failed:", err);
        res.status(500).json({ message: "Internal server error" });
      }
    });

    // --------------------------- users apis---------------------------------//
    app.post("/api/users", async (req, res) => {
      const userProfile = req.body;
      const userEmail = userProfile.email;

      try {
        // Check if user already exists by email
        const existingUser = await usersCollection.findOne({
          email: userEmail,
        });

        if (existingUser) {
          return res.status(409).send({ message: "User already exists" });
        }

        // Insert new user if not exists
        const result = await usersCollection.insertOne(userProfile);
        res.status(201).send(result);
      } catch (error) {
        console.error("❌ Error inserting user:", error);
        res.status(500).send({ error: "Internal Server Error" });
      }
    });

    // GET: Search users by partial email (case-insensitive)
    app.get("/users/search", async (req, res) => {
      const email = req.query.email;
      if (!email) return res.status(400).json({ error: "Email is required" });

      try {
        const regex = new RegExp(email, "i"); // case-insensitive
        const users = await usersCollection
          .find({ email: { $regex: regex } })
          .toArray();

        if (!users.length)
          return res.status(404).json({ error: "No users found" });

        res.json(users);
        console.log("users:", users);
      } catch (error) {
        console.error("Search error:", error);
        res.status(500).json({ error: "Internal server error" });
      }
    });

    // PATCH: Make user admin
    app.patch("/users/make-admin/:email", async (req, res) => {
      const email = req.params.email;
      const result = await usersCollection.updateOne(
        { email },
        { $set: { role: "admin" } }
      );
      res.json(result);
    });

    // PATCH: Remove user from admin
    app.patch("/users/remove-admin/:email", async (req, res) => {
      const email = req.params.email;
      const result = await usersCollection.updateOne(
        { email },
        { $set: { role: "user" } }
      );
      res.json(result);
    });

    // --------------------------- guide apis---------------------------------//

    app.get("/api/packages/random", async (req, res) => {
      try {
        const result = await packagesCollection
          .aggregate([{ $sample: { size: 3 } }])
          .toArray();
        res.json(result);
      } catch (error) {
        res.status(500).json({ error: "Failed to fetch packages" });
      }
    });

    // --------------------------- guide apis---------------------------------//

    app.get("/api/guides", async (req, res) => {
      try {
        const guides = await guidesCollection.find().toArray();
        res.send(guides);
      } catch (error) {
        res.status(500).send({ message: "Error fetching guides", error });
      }
    });

    app.get("/api/guides/random", async (req, res) => {
      try {
        const result = await guidesCollection
          .aggregate([{ $sample: { size: 6 } }])
          .toArray();

        res.json(result);
      } catch (error) {
        res.status(500).json({ message: "Error fetching random guides" });
      }
    });

    // guide apis

    app.post("/api/guide/apply", async (req, res) => {
      try {
        const guide = req.body;

        const result = await guidesCollection.insertOne(guide);
        res.send({ insertedId: result.insertedId });
      } catch (err) {
        console.error("Insert error:", err);
        res.status(500).send({ error: "Server error" });
      }
    });

    app.get("/api/guides/pending", async (req, res) => {
      try {
        const pendingGuides = await guidesCollection
          .find({ status: "pending" })
          .toArray();
        res.status(200).json(pendingGuides);
      } catch (error) {
        console.error("Error fetching pending guides:", error);
        res.status(500).json({ error: "Internal Server Error" });
      }
    });

    // pending status change

    app.patch("/api/guides/:id/approve", async (req, res) => {
      const { id } = req.params;

      try {
        // 1. Find the guide by ID
        const guide = await guidesCollection.findOne({ _id: new ObjectId(id) });

        if (!guide) {
          return res.status(404).json({ message: "Guide not found" });
        }

        const guideEmail = guide.email;

        // 2. Update guide status to 'active'
        const guideUpdate = await guidesCollection.updateOne(
          { _id: new ObjectId(id) },
          { $set: { status: "active" } }
        );

        // 3. Update user role to 'guide' based on email
        const userUpdate = await usersCollection.updateOne(
          { email: guideEmail },
          { $set: { role: "guide" } }
        );

        res.json({
          message: "Guide approved and user promoted to guide role",
          guideUpdateMatched: guideUpdate.matchedCount,
          userUpdateMatched: userUpdate.matchedCount,
        });
      } catch (err) {
        console.error("Approve error:", err);
        res.status(500).json({ message: "Internal server error" });
      }
    });

    // DELETE: Remove a guide by ID
    app.delete("/api/guides/:id", async (req, res) => {
      const { id } = req.params;

      try {
        // Validate ID format
        if (!ObjectId.isValid(id)) {
          return res.status(400).json({ message: "Invalid guide ID" });
        }

        const result = await guidesCollection.deleteOne({
          _id: new ObjectId(id),
        });

        if (result.deletedCount === 0) {
          return res.status(404).json({ message: "Guide not found" });
        }

        res.status(200).json({
          message: "Guide deleted successfully",
          deletedCount: result.deletedCount,
        });
      } catch (err) {
        console.error("Error deleting guide:", err);
        res.status(500).json({ message: "Internal server error" });
      }
    });

    // Send a ping to confirm a successful connection
    await client.db("admin").command({ ping: 1 });
    console.log(
      "Pinged your deployment. You successfully connected to MongoDB!"
    );
  } finally {
    // Ensures that the client will close when you finish/error
    // await client.close();
  }
}
run().catch(console.dir);

// Root route
app.get("/", (req, res) => {
  res.send(`
    <html>
      <head>
        <title>My Express App</title>
      </head>
      <body>
        <h1>Hello from Express!</h1>
        <p>This is a simple one-page Express.js app.</p>
      </body>
    </html>
  `);
});

// Start server
app.listen(port, () => {
  console.log(`Server running at http://localhost:${port}`);
});
